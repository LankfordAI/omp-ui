import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi, afterEach } from "vitest";
import { FLEET_TOOLS, LOCAL_MACHINE_KEY, PLAN_REVIEW_SENTINEL, PLAN_STATUS_KEY, PROJECT_TOOLS, SESSION_TOOLS, hostToolsDefinition, parseVaultDetails, type FleetDispatchRequest, type FleetDispatchResult, type FleetMachine, type FleetProjectManageOutcome, type ObsidianListEntry, type OwnedSessionRecord, type ProjectAddToolArgs, type RpcFrame, type RoutineCatalogSnapshot, type RoutineDryRunResult, type RoutineRecord, type RoutinesState, type SessionsResourceDeps, type ThemeList, type ThemeSource, type VaultRegistry, type VaultToolDetails } from "@omp-ui/core";
import { HostBridge, HOST_ANSWER_WATCHDOG_MS, type FleetBridgeDeps, type HostBridgeDeps, type HostCallControl, type ProjectBridgeDeps, type SessionDispatchBridgeDeps, type VaultBridgeDeps, type VaultTabContext } from "./host-bridge";
import type { ConfinedPlanRead } from "./plan-file";
import { ArtifactService } from "./artifact-service";
import { withArtifactReferenceContext, withArtifactRefreshContext, type ArtifactJson } from "@omp-ui/core";
import { artifactSourceHash } from "./artifact-source";

const PLAN_ABS = "/sessions/lineage/plan-abc-plan.md";

function reviewFrame(planAbsPath: string | null): RpcFrame {
  const payload: Record<string, unknown> = { title: "Ship it", planFilePath: "local://plan-abc-plan.md" };
  if (planAbsPath !== null) payload.planAbsPath = planAbsPath;
  return {
    type: "extension_ui_request",
    id: "e1",
    method: "select",
    title: PLAN_REVIEW_SENTINEL + JSON.stringify(payload),
  };
}

function toolCallFrame(id: string, toolName: string, args: unknown): RpcFrame {
  return { type: "host_tool_call", id, toolCallId: `tc-${id}`, toolName, arguments: args };
}

function assistantToolFrame(id = "tc-h1", name = "omp-ui_render_html", type = "message_start"): RpcFrame {
  return { type, message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }] } };
}

function uriRequestFrame(id: string, url: string, operation: "read" | "write" = "read"): RpcFrame {
  return { type: "host_uri_request", id, operation, url };
}

interface Fixture {
  bridge: HostBridge;
  sent: RpcFrame[];
  send: (frame: RpcFrame) => void;
  notices: { tabId: string; title: string | null; message: string }[];
  reads: { root: string; absPath: string }[];
  setRead: (read: ConfinedPlanRead) => void;
  setSnapshot: (snapshot: { text: string; sourceHash: string } | null) => void;
  setPlanRoot: (root: string | null) => void;
  setCapabilitySession: (sessionId: string | null) => void;
}

function fixture(overrides: Partial<HostBridgeDeps> = {}): Fixture {
  const sent: RpcFrame[] = [];
  const notices: { tabId: string; title: string | null; message: string }[] = [];
  const reads: { root: string; absPath: string }[] = [];
  let read: ConfinedPlanRead = { ok: true, text: "# plan", sourceHash: "f".repeat(64), bytes: 6 };
  let snapshot: { text: string; sourceHash: string } | null = null;
  let planRoot: string | null = "/sessions/lineage";
  let capabilitySessionId: string | null = null;
  const deps: HostBridgeDeps = {
    readPlanFile: async (root, absPath) => {
      reads.push({ root, absPath });
      return read;
    },
    planSnapshot: () => snapshot,
    planRoot: () => planRoot,
    notify: (tabId, title, message) => {
      notices.push({ tabId, title, message });
      return "posted";
    },
    capabilitySessionId: () => capabilitySessionId,
    log: () => {},
    ...overrides,
  };
  return {
    bridge: new HostBridge(deps),
    sent,
    send: (frame) => sent.push(frame),
    notices,
    reads,
    setRead: (next) => {
      read = next;
    },
    setSnapshot: (next) => {
      snapshot = next;
    },
    setPlanRoot: (next) => {
      planRoot = next;
    },
    setCapabilitySession: (next) => {
      capabilitySessionId = next;
    },
  };
}

/** One microtask flush settles the resolvers' awaits. */
async function settled(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("HostBridge.notify", () => {
  it("answers the tool call once with the posted text", async () => {
    const f = fixture();
    expect(
      f.bridge.route("t1", toolCallFrame("h1", "omp-ui_notify", { message: "  build done  " }), f.send),
    ).toBe(true);
    await settled();
    expect(f.notices).toEqual([{ tabId: "t1", title: null, message: "  build done  " }]);
    expect(f.sent).toEqual([
      { type: "host_tool_result", id: "h1", result: { content: [{ type: "text", text: "posted" }] } },
    ]);
  });

  it("passes an explicit title through", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_notify", { message: "x", title: "Heads up" }), f.send);
    await settled();
    expect(f.notices[0].title).toBe("Heads up");
  });

  it("refuses an unknown tool with an error result", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "evil_tool", {}), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(f.sent[0])).toContain("evil_tool");
  });

  it("refuses a missing or blank message", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_notify", {}), f.send);
    f.bridge.route("t1", toolCallFrame("h2", "omp-ui_notify", { message: "   " }), f.send);
    await settled();
    expect(f.sent).toHaveLength(2);
    for (const frame of f.sent) expect(frame).toMatchObject({ isError: true });
    expect(f.notices).toHaveLength(0);
  });

  it("reports a throwing notifier as an error result", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      notify: () => {
        throw new Error("dbus down");
      },
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_notify", { message: "x" }), (frame) => sent.push(frame));
    await settled();
    expect(sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
  });
});

describe("HostBridge render_html (issue #994)", () => {
  it("answers a valid artifact exactly once with a success result omp accepts", async () => {
    const f = fixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", { title: "Chart", html: "<canvas></canvas>" }), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", result: { content: [{ type: "text" }] } });
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(JSON.stringify(f.sent[0])).toContain("Chart");
  });

  it("refuses an artifact the card would not show, telling the model why", async () => {
    const f = fixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", { title: "Chart" }), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(f.sent[0])).toContain("html must be a non-empty string");
  });
});

describe("HostBridge render_ui and omp-ui://openui/spec (issue #1584)", () => {
  const validUi = 'root = Card([header])\nheader = CardHeader("Status", "Healthy")';
  const directRefusal =
    "render_ui refused: call omp-ui_render_ui directly as its own tool call; calls from eval or subagents get no transcript card.";

  it("refuses unobserved or eval-wrapped omp-ui_render_ui calls", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("u1", "omp-ui_render_ui", { ui: validUi }), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "u1", isError: true });
    expect(resultText(f.sent[0])).toBe(directRefusal);
  });

  it.each(["message_start", "toolcall_start"] as const)(
    "admits direct omp-ui_render_ui via %s and refuses second replay",
    async (shape) => {
      const f = fixture();
      const observed: RpcFrame =
        shape === "message_start"
          ? assistantToolFrame("tc-u1", "omp-ui_render_ui", "message_start")
          : {
              type: "message_update",
              assistantMessageEvent: {
                type: "toolcall_start",
                contentIndex: 0,
                block: { type: "toolCall", id: "tc-u1", name: "omp-ui_render_ui" },
              },
            };
      f.bridge.route("t1", observed, f.send);
      f.bridge.route(
        "t1",
        toolCallFrame("u1", "omp-ui_render_ui", { title: "Health", ui: validUi }),
        f.send,
      );
      await settled();
      expect(f.sent).toHaveLength(1);
      expect(f.sent[0]).toMatchObject({
        type: "host_tool_result",
        id: "u1",
        result: { content: [{ type: "text" }] },
      });
      expect(f.sent[0]).not.toHaveProperty("isError");
      expect(resultText(f.sent[0])).toContain("Health");

      // Replaying the same toolCallId must be refused.
      f.bridge.route("t1", assistantToolFrame("tc-u1", "omp-ui_render_ui", "message_end"), f.send);
      f.bridge.route(
        "t1",
        { ...toolCallFrame("u2", "omp-ui_render_ui", { ui: validUi }), toolCallId: "tc-u1" },
        f.send,
      );
      await settled();
      expect(f.sent).toHaveLength(2);
      expect(f.sent[1]).toMatchObject({ type: "host_tool_result", id: "u2", isError: true });
      expect(resultText(f.sent[1])).toBe(directRefusal);
    },
  );

  it("returns actionable errors for invalid args and invalid OpenUI Lang programs", async () => {
    const f = fixture();
    f.bridge.route("t1", assistantToolFrame("tc-u1", "omp-ui_render_ui"), f.send);
    f.bridge.route(
      "t1",
      toolCallFrame("u1", "omp-ui_render_ui", { ui: "```openui\nroot = Card([])\n```" }),
      f.send,
    );
    f.bridge.route("t1", assistantToolFrame("tc-u2", "omp-ui_render_ui"), f.send);
    f.bridge.route(
      "t1",
      toolCallFrame("u2", "omp-ui_render_ui", { ui: 'root = Card([x])\nx = FakeComp("a")' }),
      f.send,
    );
    f.bridge.route("t1", assistantToolFrame("tc-u3", "omp-ui_render_ui"), f.send);
    f.bridge.route(
      "t1",
      toolCallFrame("u3", "omp-ui_render_ui", { ui: `root = Card(${"[".repeat(5000)}${"]".repeat(5000)})` }),
      f.send,
    );
    await settled();
    expect(f.sent).toHaveLength(3);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "u1", isError: true });
    expect(resultText(f.sent[0])).toContain("without markdown code fences");
    expect(f.sent[1]).toMatchObject({ type: "host_tool_result", id: "u2", isError: true });
    expect(resultText(f.sent[1])).toContain("FakeComp");
    expect(resultText(f.sent[1])).toContain("omp-ui://openui/spec");
    expect(f.sent[2]).toMatchObject({ type: "host_tool_result", id: "u3", isError: true });
    expect(resultText(f.sent[2])).toContain("render_ui refused:");
  });

  it("serves omp-ui://openui/spec as read-only text/markdown and rejects writes", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("spec-r", "omp-ui://openui/spec", "read"), f.send);
    f.bridge.route("t1", uriRequestFrame("spec-w", "omp-ui://openui/spec", "write"), f.send);
    await settled();
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "spec-r",
      contentType: "text/markdown",
    });
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(String((f.sent[0] as Record<string, unknown>).content)).toContain("Card");
    expect(f.sent[1]).toMatchObject({
      type: "host_uri_result",
      id: "spec-w",
      isError: true,
      error: "the omp-ui:// scheme is read-only",
    });
  });

  it("serves all 5 omp-ui://openui/spec/<section> URIs (including query strings), rejects writes and invalid slugs", async () => {
    const f = fixture();
    const cases = [
      { id: "s-cards", url: "omp-ui://openui/spec/cards?v=1", expected: "SnippetCardBlock" },
      { id: "s-forms", url: "omp-ui://openui/spec/forms", expected: "FormControl" },
      { id: "s-functions", url: "omp-ui://openui/spec/functions", expected: "@Count" },
      { id: "s-artifacts", url: "omp-ui://openui/spec/artifacts", expected: "Managed OpenUI Artifacts" },
      { id: "s-examples", url: "omp-ui://openui/spec/examples", expected: "Example 1 —" },
    ];
    for (const c of cases) {
      f.bridge.route("t1", uriRequestFrame(c.id, c.url, "read"), f.send);
    }
    f.bridge.route("t1", uriRequestFrame("s-write", "omp-ui://openui/spec/cards", "write"), f.send);
    f.bridge.route("t1", uriRequestFrame("s-empty", "omp-ui://openui/spec/", "read"), f.send);
    f.bridge.route("t1", uriRequestFrame("s-unknown", "omp-ui://openui/spec/unknown", "read"), f.send);
    f.bridge.route("t1", uriRequestFrame("s-nested", "omp-ui://openui/spec/cards/extra", "read"), f.send);
    await settled();

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i]!;
      expect(f.sent[i]).toMatchObject({
        type: "host_uri_result",
        id: c.id,
        contentType: "text/markdown",
      });
      expect(f.sent[i]).not.toHaveProperty("isError");
      expect(String((f.sent[i] as Record<string, unknown>).content)).toContain(c.expected);
    }
    expect(f.sent[5]).toMatchObject({
      id: "s-write",
      isError: true,
      error: "the omp-ui:// scheme is read-only",
    });
    expect(f.sent[6]).toMatchObject({
      id: "s-empty",
      isError: true,
      error: 'unknown openui/spec section ""; available: cards, forms, functions, artifacts, examples',
    });
    expect(f.sent[7]).toMatchObject({
      id: "s-unknown",
      isError: true,
      error: 'unknown openui/spec section "unknown"; available: cards, forms, functions, artifacts, examples',
    });
    expect(f.sent[8]).toMatchObject({
      id: "s-nested",
      isError: true,
      error: 'unknown openui/spec section "cards/extra"; available: cards, forms, functions, artifacts, examples',
    });
  });

  it("points invalid Form program errors to omp-ui://openui/spec/forms", async () => {
    const f = fixture();
    f.bridge.route("t1", assistantToolFrame("tc-u1", "omp-ui_render_ui"), f.send);
    f.bridge.route(
      "t1",
      toolCallFrame("u1", "omp-ui_render_ui", { ui: 'root = Card([f])\nf = Form("x")' }),
      f.send,
    );
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "u1", isError: true });
    expect(resultText(f.sent[0])).toContain("omp-ui://openui/spec/forms");
  });

  it("serves omp-ui://artifacts/spec as read-only text/markdown even without artifacts dep, and keeps reference URIs routed to artifacts", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("aspec-r", "omp-ui://artifacts/spec", "read"), f.send);
    f.bridge.route("t1", uriRequestFrame("aspec-w", "omp-ui://artifacts/spec", "write"), f.send);
    f.bridge.route("t1", uriRequestFrame("aref-none", "omp-ui://artifacts/reference/00000000-0000-4000-8000-000000000001/manifest", "read"), f.send);
    await settled();
    expect(f.sent).toHaveLength(3);
    expect(f.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "aspec-r",
      contentType: "text/markdown",
    });
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(String((f.sent[0] as Record<string, unknown>).content)).toContain("window.ompArtifact.load()");
    expect(f.sent[1]).toMatchObject({
      type: "host_uri_result",
      id: "aspec-w",
      isError: true,
      error: "the omp-ui:// scheme is read-only",
    });
    expect(f.sent[2]).toMatchObject({
      type: "host_uri_result",
      id: "aref-none",
      isError: true,
      error: "Artifact library is unavailable",
    });

    const af = artifactFixture();
    af.bridge.route("t1", uriRequestFrame("aspec-with-service", "omp-ui://artifacts/spec", "read"), af.send);
    await settled();
    expect(af.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "aspec-with-service",
      contentType: "text/markdown",
    });
    expect(String((af.sent[0] as Record<string, unknown>).content)).toContain("valueFile");
  });

  it("supports query strings and :start-end line selectors on omp-ui://artifacts/spec and rejects unknown artifacts paths cleanly", async () => {
    const af = artifactFixture();
    af.bridge.route("t1", uriRequestFrame("aspec-q", "omp-ui://artifacts/spec?v=1", "read"), af.send);
    af.bridge.route("t1", uriRequestFrame("aspec-lines", "omp-ui://artifacts/spec:1-3", "read"), af.send);
    af.bridge.route("t1", uriRequestFrame("aunknown", "omp-ui://artifacts/unknown", "read"), af.send);
    await settled();
    expect(af.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "aspec-q",
      contentType: "text/markdown",
    });
    expect(af.sent[0]).not.toHaveProperty("isError");
    expect(af.sent[1]).toMatchObject({
      type: "host_uri_result",
      id: "aspec-lines",
      contentType: "text/markdown",
    });
    expect(String((af.sent[1] as Record<string, unknown>).content).split("\n")).toHaveLength(3);
    expect(af.sent[2]).toMatchObject({
      type: "host_uri_result",
      id: "aunknown",
      isError: true,
    });
    expect(String((af.sent[2] as Record<string, unknown>).error)).toContain('unknown omp-ui resource "artifacts/unknown"');
  });

  it("preserves colons in session summary URIs without applying doc line-selector splitting", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("sess-colon", "omp-ui://sessions/a:b/summary", "read"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "sess-colon",
      isError: true,
    });
    expect(String((f.sent[0] as Record<string, unknown>).error)).not.toContain("unknown omp-ui resource");
  });
});

const artifactCleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of artifactCleanups.splice(0)) cleanup(); });

function artifactFixture(enabled = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-artifact-"));
  const owner = randomUUID();
  const sessionId = randomUUID();
  const runtimeKey = randomUUID();
  let sourcePath: string | null = null;
  const service = new ArtifactService({ registryFile: path.join(root, "registry.json"), ownerInstanceId: () => owner,
    enabled: () => enabled, sourcePath: async () => sourcePath,
    resolveTarget: () => ({ ownerInstanceId: owner, lineageDir: root, sessionId, runtimeKey, native: true, originContext: { kind: "chat" } }) });
  const stageRender = vi.spyOn(service, "stageRender");
  const stageCapture = vi.spyOn(service, "stageCapture");
  let retainedSession: string | null = sessionId;
  const bridge = new HostBridge({ ...fixtureDeps(), artifacts: service, capabilitySessionId: () => retainedSession });
  const sent: RpcFrame[] = [];
  const send = (frame: RpcFrame): void => { sent.push(frame); };
  artifactCleanups.push(() => { bridge.forget("t1"); service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, service, stageRender, stageCapture, bridge, sent, send,
    setSourcePath: (file: string): void => { sourcePath = file; },
    setSession: (id: string | null): void => { retainedSession = id; }, sessionId };
}

function bridgeDataset(value: ArtifactJson = [1, 2]) {
  return { id: "rows", title: "Rows", schema: "rows-v1", value, provenance: {
    source: { kind: "file", label: "Report" }, method: { kind: "import", description: "Read report" },
    capturedAt: "2026-11-08T00:00:00.000Z", refresh: { kind: "session", instructions: "Read report", requiredSources: [] },
  } };
}

describe("artifact direct-call admission", () => {
  const args = { title: "Chart", html: "<p>Chart</p>" };
  const refusal = "render_html refused: call omp-ui_render_html directly as its own tool call; calls from eval or subagents get no transcript card and cannot be kept.";

  it.each([true, false])("refuses unobserved malformed render before parsing or storage, enabled=%s", async enabled => {
    const f = artifactFixture(enabled);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", {}), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ isError: true });
    expect(resultText(f.sent[0])).toBe(refusal);
    expect(f.stageRender).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(f.root, "artifacts"))).toBe(false);
  });

  it.each(["message_start", "message_end", "start", "partial", "end"])("admits exact direct identity from %s", async shape => {
    const f = artifactFixture();
    const block = { type: "toolCall", id: "tc-h1", name: "omp-ui_render_html" };
    const observed: RpcFrame = shape.startsWith("message_") ? assistantToolFrame("tc-h1", "omp-ui_render_html", shape)
      : { type: "message_update", assistantMessageEvent: { type: shape === "end" ? "toolcall_end" : shape === "partial" ? "toolcall_delta" : "toolcall_start", contentIndex: 1,
        ...(shape === "end" ? { toolCall: block } : shape === "partial" ? { partial: { content: [{ type: "text" }, block] } } : { block }) } };
    f.bridge.route("t1", observed, f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(f.stageRender).toHaveBeenCalledTimes(1);
    expect(f.sent[0]).toHaveProperty("result.details.artifactDraft.draftId");
  });

  it.each(["execution", "nested", "prefix", "wrong-id", "wrong-name", "other-tab", "non-assistant", "missing-id", "wrong-index"])("refuses %s identity without staging", async kind => {
    const f = artifactFixture();
    let frame = assistantToolFrame();
    if (kind === "execution") frame = { type: "tool_execution_start", toolCallId: "tc-h1", toolName: "omp-ui_render_html" };
    if (kind === "nested") frame = { type: "message_start", message: { role: "assistant", content: [{ type: "toolCall", id: "eval", name: "eval", arguments: { toolCall: { id: "tc-h1", name: "omp-ui_render_html" } } }] } };
    if (kind === "prefix") frame = assistantToolFrame("tc-h1", "omp-ui_render_html_extra");
    if (kind === "wrong-id") frame = assistantToolFrame("tc-other");
    if (kind === "wrong-name") frame = assistantToolFrame("tc-h1", "omp-ui_artifact_capture");
    if (kind === "non-assistant") frame = { type: "message_end", message: { role: "user", content: [{ type: "toolCall", id: "tc-h1", name: "omp-ui_render_html" }] } };
    if (kind === "wrong-index") frame = { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, partial: { content: [{ type: "toolCall", id: "tc-h1", name: "omp-ui_render_html" }] } } };
    f.bridge.route(kind === "other-tab" ? "t2" : "t1", frame, f.send);
    const call = toolCallFrame("h1", "omp-ui_render_html", args);
    if (kind === "missing-id") delete call.toolCallId;
    f.bridge.route("t1", call, f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(resultText(f.sent[0])).toBe(refusal);
    expect(f.stageRender).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(f.root, "artifacts"))).toBe(false);
  });

  it.each(["turn", "session-info", "config", "forget"])("clears pending admission on %s", async reset => {
    const f = artifactFixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    if (reset === "forget") f.bridge.forget("t1");
    else f.bridge.route("t1", reset === "turn" ? { type: "turn_start" } : { type: reset === "config" ? "config_update" : "session_info_update", sessionId: "changed" }, f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(resultText(f.sent[0])).toBe(refusal);
    expect(f.stageRender).not.toHaveBeenCalled();
  });

  it("preserves admission for unchanged or initially unknown session identity", async () => {
    const f = artifactFixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", { type: "session_info_update", sessionId: f.sessionId }, f.send);
    f.setSession(null);
    f.bridge.route("t1", { type: "config_update", sessionId: "first-observed" }, f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    expect(f.stageRender).toHaveBeenCalledTimes(1);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
  });

  it("does not rearm a consumed call from whole-message or delta replay", async () => {
    const f = artifactFixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    f.bridge.route("t1", assistantToolFrame("tc-h1", "omp-ui_render_html", "message_end"), f.send);
    f.bridge.route("t1", { type: "message_update", assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: { type: "toolCall", id: "tc-h1", name: "omp-ui_render_html" } } }, f.send);
    f.bridge.route("t1", { ...toolCallFrame("h2", "omp-ui_render_html", args), toolCallId: "tc-h1" }, f.send);
    await settled();
    expect(f.sent).toHaveLength(2);
    expect(resultText(f.sent[1])).toBe(refusal);
    expect(f.stageRender).toHaveBeenCalledTimes(1);
  });

  it.each(["captured", "failed"])("refuses indirect %s capture before storage", async status => {
    const f = artifactFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_artifact_capture", { status }), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ isError: true });
    expect(resultText(f.sent[0])).toBe("artifact_capture refused: call omp-ui_artifact_capture directly as its own tool call; calls from eval or subagents get no transcript card and cannot be kept.");
    expect(f.stageCapture).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(f.root, "artifacts"))).toBe(false);
  });
  it("materializes file-backed datasets without rewriting source arguments or inline values", async () => {
    const f = artifactFixture();
    const stem = `2026-11-09T00-00-00-000Z_${f.sessionId}`;
    const transcript = path.join(f.root, `${stem}.jsonl`);
    fs.writeFileSync(transcript, JSON.stringify({ type: "session", id: f.sessionId }) + "\n");
    const local = path.join(f.root, stem, "local");
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, "rows.json"), JSON.stringify([{ value: 7 }]));
    f.setSourcePath(transcript);
    const { value: _value, ...metadata } = bridgeDataset();
    const inline = { ...bridgeDataset(null), id: "inline" };
    const authored = { ...args, artifact: { protocolVersion: 1, stateSchema: "view-v1", initialState: {},
      datasets: [{ ...metadata, valueFile: "local://rows.json" }, inline] } };
    const original = JSON.stringify(authored);
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", authored), f.send);
    const draft = await f.stageRender.mock.results[0]!.value;
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(JSON.stringify(authored)).toBe(original);
    expect(draft.source.sourceHash).toBe(artifactSourceHash(authored));
    const surface = f.service.resolveSurface({ draftId: draft.draftId });
    expect(surface.datasets.rows!.value).toEqual([{ value: 7 }]);
    expect(surface.datasets.inline!.value).toBeNull();
  });

  it("allows a newly observed call after consumed identities reset on a new turn", async () => {
    const f = artifactFixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    f.bridge.route("t1", { type: "turn_start" }, f.send);
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", { ...toolCallFrame("h2", "omp-ui_render_html", args), toolCallId: "tc-h1" }, f.send);
    await settled();
    expect(f.sent).toHaveLength(2);
    expect(f.sent.every(frame => frame.isError !== true)).toBe(true);
    expect(f.stageRender).toHaveBeenCalledTimes(2);
  });

  it("does not consume the observed identity on an ID or name mismatch", async () => {
    const f = artifactFixture();
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", { ...toolCallFrame("wrong-name", "omp-ui_artifact_capture", {}), toolCallId: "tc-h1" }, f.send);
    f.bridge.route("t1", toolCallFrame("wrong-id", "omp-ui_render_html", args), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    await settled();
    expect(f.sent).toHaveLength(3);
    expect(f.sent.slice(0, 2).every(frame => frame.isError === true)).toBe(true);
    expect(f.sent[2]).not.toHaveProperty("isError");
    expect(f.stageRender).toHaveBeenCalledTimes(1);
    expect(f.stageCapture).not.toHaveBeenCalled();
  });

  it.each(["cancel", "forget", "watchdog"])("revokes asynchronous staging authority after %s", async reason => {
    vi.useFakeTimers();
    const f = artifactFixture();
    const blocked = deferred<void>();
    let authorize: (() => void) | undefined;
    f.stageRender.mockImplementation(async request => {
      authorize = request.authorizeRequest;
      await blocked.promise;
      request.authorizeRequest?.();
      throw new Error("Unexpected authorization");
    });
    f.bridge.route("t1", assistantToolFrame(), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_render_html", args), f.send);
    expect(f.bridge.answeredIds("t1").has("h1")).toBe(true);
    if (reason === "cancel") f.bridge.route("t1", { type: "host_tool_cancel", id: "cancel", targetId: "h1" }, f.send);
    else if (reason === "forget") f.bridge.forget("t1");
    else await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS);
    expect(authorize).toBeDefined();
    expect(() => authorize!()).toThrow("no longer pending");
    blocked.release(undefined);
    await settled();
    expect(f.sent).toHaveLength(reason === "watchdog" ? 1 : 0);
    expect(fs.existsSync(path.join(f.root, "artifacts"))).toBe(false);
  });


  it.each(["captured", "failed"])("keeps direct %s capture behind human review", async status => {
    const f = artifactFixture();
    const draft = await f.service.stageRender({ tabId: "t1", toolCallId: "setup", args: { ...args, artifact: { protocolVersion: 1, stateSchema: "view-v1", initialState: {}, datasets: [bridgeDataset()] } } });
    const kept = f.service.keep({ draftId: draft.draftId, title: "Rows" });
    const versions = { artifactId: kept.artifactId, codeRevisionId: kept.currentCodeRevisionId, dataSnapshotId: kept.currentDataSnapshotId };
    const refresh = f.service.prepareRefresh({ targetTabId: "t1", ...versions, datasetIds: ["rows"] });
    f.service.admitPrompt({ tabId: "t1", text: withArtifactRefreshContext(withArtifactReferenceContext("Use this context", [refresh.reference]), [{ version: 1 as const, refreshRequestId: refresh.request.refreshRequestId, artifactId: refresh.request.artifactId, title: "T", datasetIds: ["rows"] }]) });
    f.bridge.route("t1", assistantToolFrame("tc-h1", "omp-ui_artifact_capture"), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_artifact_capture", { status, refreshRequestId: refresh.request.refreshRequestId,
      ...(status === "captured" ? { datasets: [bridgeDataset([9])] } : { message: "Source unavailable" }) }), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    expect(f.sent[0]).toHaveProperty("result.details.artifactCapture.status", status);
    expect(f.service.resolveSurface(versions).datasets.rows!.value).toEqual([1, 2]);
    expect(f.service.describe({ artifactId: kept.artifactId }).captures).toHaveLength(status === "captured" ? 1 : 0);
    expect(f.stageCapture).toHaveBeenCalledTimes(1);
  });
});

describe("HostBridge device tool (issue #1006)", () => {
  it("answers through deps.device, passing content and the error flag through", async () => {
    const calls: { tabId: string; args: unknown }[] = [];
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      device: {
        run: async (tabId, args) => {
          calls.push({ tabId, args });
          return { content: [{ type: "text", text: "exit 1" }], isError: true };
        },
      },
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_device", { command: "snapshot" }), (frame) => sent.push(frame));
    await settled();
    expect(calls).toEqual([{ tabId: "t1", args: { command: "snapshot" } }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "host_tool_result",
      id: "h1",
      isError: true,
      result: { content: [{ type: "text", text: "exit 1" }] },
    });
  });

  it("answers a successful run without the error flag", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      device: { run: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }) },
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_device", {}), (frame) => sent.push(frame));
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("isError");
  });

  it("answers unavailable when no device deps are wired", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_device", {}), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(f.sent[0])).toContain("device tools are unavailable");
  });
});

describe("HostBridge theme tool (issue #1168)", () => {
  const ARGS = { label: "Dusk", seeds: { canvas: "#1a1b26" } };

  // The post-write read every theme answer builds from (#1175): system mode,
  // a dark host scheme, Dusk as the dark pick so a light write does not paint.
  const LIST: ThemeList = {
    mode: "system",
    effectiveLabel: "Dusk",
    scheme: "dark",
    motion: true,
    slots: { themeId: "graphite", lightThemeId: "light", darkThemeId: "custom-dusk-abc123" },
    themes: [
      { id: "graphite", label: "Graphite", dark: true, backdrop: false },
      { id: "light", label: "Light", dark: false, backdrop: false },
      { id: "custom-dusk-abc123", label: "Dusk", dark: true, backdrop: true },
    ],
  };
  const themeDeps = (over: Partial<HostBridgeDeps["theme"]> = {}): NonNullable<HostBridgeDeps["theme"]> => ({
    save: async () => ({ ok: true, source: SAVED }),
    apply: async () => ({ slot: "themeId", painting: true }),
    list: async () => LIST,
    set: async () => ({ ok: true, wrote: [], modeChanged: false, motion: null, list: LIST }),
    ...over,
  });

  it("answers a saved theme with its id", async () => {
    const calls: { tabId: string; args: unknown }[] = [];
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async (tabId, args) => {
          calls.push({ tabId, args });
          return { ok: true, source: { id: "custom-dusk-abc123", label: args.label } as ThemeSource };
        },
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", ARGS), (frame) => sent.push(frame));
    await settled();
    expect(calls).toEqual([{ tabId: "t1", args: ARGS }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "host_tool_result", id: "h1" });
    expect(sent[0]).not.toHaveProperty("isError");
    expect(JSON.stringify(sent[0])).toContain("custom-dusk-abc123");
  });

  it("answers a gate refusal as an error listing the failing pairing", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async () => ({
          ok: false,
          reason: "gate",
          label: "Dusk",
          failures: [{ kind: "contrast", label: "ink on surface", fg: "#777777", bg: "#808080", ratio: 1.05, min: 10 }],
        }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", ARGS), (frame) => sent.push(frame));
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(sent[0])).toContain("ink on surface");
  });

  const SAVED = { id: "custom-dusk-abc123", label: "Dusk" } as ThemeSource;

  it("applies the saved source when apply is set and names the fixed paint (#1169, #1176)", async () => {
    const applied: ThemeSource[] = [];
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async () => ({ ok: true, source: SAVED }),
        apply: async (source) => {
          applied.push(source);
          return { slot: "themeId", painting: true };
        },
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", { ...ARGS, apply: true }), (frame) => sent.push(frame));
    await settled();
    expect(applied).toEqual([SAVED]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("isError");
    expect(JSON.stringify(sent[0])).toContain("Every connected client now paints it.");
  });

  it("answers a system-slot apply that does not paint honestly, never claiming every window (#1176)", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async () => ({ ok: true, source: SAVED }),
        apply: async () => ({ slot: "lightThemeId", painting: false }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", { ...ARGS, apply: true }), (frame) => sent.push(frame));
    await settled();
    const text = JSON.stringify(sent[0]);
    expect(text).toContain("The OS on this host is in dark mode, so windows still show Dusk");
    expect(text).not.toContain("every window");
  });

  it("answers a system-slot apply that does paint with the matching-scheme sentence (#1176)", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async () => ({ ok: true, source: SAVED }),
        apply: async () => ({ slot: "darkThemeId", painting: true }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", { ...ARGS, apply: true }), (frame) => sent.push(frame));
    await settled();
    expect(JSON.stringify(sent[0])).toContain(
      "This host shows it now; clients whose OS is in the other scheme keep their matching pick.",
    );
  });

  it("never calls apply without the flag and keeps the picks-it sentence", async () => {
    const apply = vi.fn(async () => ({ slot: "themeId" as const, painting: true }));
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({ save: async () => ({ ok: true, source: SAVED }), apply }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", ARGS), (frame) => sent.push(frame));
    await settled();
    expect(apply).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).toContain("the user picks it to apply it.");
  });

  it.each([
    ["a rejected apply", () => Promise.reject(new Error("registry gone"))],
    ["a null apply", () => Promise.resolve(null)],
  ])("answers the save plus the refusal line after %s", async (_label, applyImpl) => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({ save: async () => ({ ok: true, source: SAVED }), apply: applyImpl }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", { ...ARGS, apply: true }), (frame) => sent.push(frame));
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("isError");
    const text = JSON.stringify(sent[0]);
    expect(text).toContain("custom-dusk-abc123");
    expect(text).toContain("apply refused: the theme is saved but was not applied.");
  });

  it("answers the gate error and never applies when apply is set on a refusal", async () => {
    const apply = vi.fn(async () => ({ slot: "themeId" as const, painting: true }));
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: themeDeps({
        save: async () => ({ ok: false, reason: "gate", label: "Dusk", failures: [] }),
        apply,
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", { ...ARGS, apply: true }), (frame) => sent.push(frame));
    await settled();
    expect(apply).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
  });

  it("answers unavailable when no theme deps are wired", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_save", ARGS), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(f.sent[0])).toContain("theme tools are unavailable");
  });

  it.each(["omp-ui_theme_list", "omp-ui_theme_set"] as const)("answers %s unavailable with no deps", async (name) => {
    const f = fixture();
    // An id argument parses for both names, so the refusal comes from the seam.
    f.bridge.route("t1", toolCallFrame("h1", name, { id: "nord" }), f.send);
    await settled();
    expect(JSON.stringify(f.sent[0])).toContain("theme tools are unavailable");
  });
});

describe("HostBridge theme list/set tools (issue #1175)", () => {
  const LIST: ThemeList = {
    mode: "system",
    effectiveLabel: "Dusk",
    scheme: "dark",
    motion: false,
    slots: { themeId: "graphite", lightThemeId: "light", darkThemeId: "custom-dusk-abc123" },
    themes: [
      { id: "graphite", label: "Graphite", dark: true, backdrop: false },
      { id: "custom-dusk-abc123", label: "Dusk", dark: true, backdrop: true },
    ],
  };
  const deps = (over: Partial<NonNullable<HostBridgeDeps["theme"]>> = {}): NonNullable<HostBridgeDeps["theme"]> => ({
    save: async () => ({ ok: false, reason: "invalid", message: "unused" }),
    apply: async () => null,
    list: async () => LIST,
    set: async () => ({ ok: true, wrote: [], modeChanged: false, motion: null, list: LIST }),
    ...over,
  });

  it("renders the list as mode line, slot lines, motion, then one line per theme", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({ ...fixtureDeps(), theme: deps() });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_list", {}), (frame) => sent.push(frame));
    await settled();
    expect(sent[0]).not.toHaveProperty("isError");
    const text = JSON.stringify(sent[0]);
    expect(text).toContain("Mode: system; showing Dusk (this host's OS is dark).");
    expect(text).toContain("fixed pick: graphite — Graphite");
    expect(text).toContain("light pick: light — light");
    expect(text).toContain("dark pick: custom-dusk-abc123 — Dusk");
    expect(text).toContain("Backdrop motion: off.");
    expect(text).toContain("graphite — Graphite (dark)");
    expect(text).toContain("custom-dusk-abc123 — Dusk (dark, backdrop)");
  });

  it("refuses an empty theme_set before touching deps and names the message", async () => {
    const list = vi.fn(async () => LIST);
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({ ...fixtureDeps(), theme: deps({ list }) });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", {}), (frame) => sent.push(frame));
    await settled();
    expect(list).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ type: "host_tool_result", id: "h1", isError: true });
    expect(JSON.stringify(sent[0])).toContain("theme_set refused: pass at least one of id, slot, mode, motion");
  });

  it("names an unknown field path in the refusal", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({ ...fixtureDeps(), theme: deps() });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", { idd: "nord" }), (frame) => sent.push(frame));
    await settled();
    expect(JSON.stringify(sent[0])).toContain("theme_set refused: unknown field idd");
  });

  it("answers a fixed-mode set with the every-client sentence and the motion line", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: deps({
        set: async () => ({ ok: true, wrote: ["themeId"], modeChanged: false, motion: true, list: LIST }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", { id: "graphite", motion: true }), (frame) => sent.push(frame));
    await settled();
    const text = JSON.stringify(sent[0]);
    expect(text).toContain("Wrote graphite to the fixed pick. Every connected client now paints it.");
    expect(text).toContain("Backdrop motion is on — animated scenes cost about 7 points of GPU while the window is visible.");
  });

  it("answers a non-painting system write with the OS-scheme sentence", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: deps({
        set: async () => ({ ok: true, wrote: ["lightThemeId"], modeChanged: false, motion: null, list: LIST }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", { id: "light", slot: "light" }), (frame) => sent.push(frame));
    await settled();
    const text = JSON.stringify(sent[0]);
    // JSON.stringify escapes the sentence's quotes around fixed.
    expect(text).toContain('The OS on this host is in dark mode, so windows still show Dusk; pass mode:\\"fixed\\" to paint it now.');
  });

  it("answers a painting system write with the matching-scheme sentence", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: deps({
        set: async () => ({ ok: true, wrote: ["darkThemeId"], modeChanged: false, motion: null, list: LIST }),
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", { id: "custom-dusk-abc123" }), (frame) => sent.push(frame));
    await settled();
    const text = JSON.stringify(sent[0]);
    expect(text).toContain("This host shows it now; clients whose OS is in the other scheme keep their matching pick.");
  });

  it("answers a mode flip with the showing line and a refusal verbatim", async () => {
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      theme: deps({
        set: async (args) =>
          args.mode === "fixed"
            ? { ok: false, reason: 'slot targets a system-mode pick; with mode fixed the theme needs no slot' }
            : { ok: true, wrote: [], modeChanged: true, motion: null, list: LIST },
      }),
    });
    bridge.route("t1", toolCallFrame("h1", "omp-ui_theme_set", { mode: "system" }), (frame) => sent.push(frame));
    await settled();
    expect(JSON.stringify(sent[0])).toContain(
      "Theme mode is now system; showing Dusk.",
    );
    bridge.route("t1", toolCallFrame("h2", "omp-ui_theme_set", { id: "graphite", mode: "fixed", slot: "dark" }), (frame) => sent.push(frame));
    await settled();
    expect(JSON.stringify(sent[1])).toContain("theme_set refused: slot targets a system-mode pick");
  });
});

describe("HostBridge omp-ui://plan", () => {
  it("answers no-plan-before-any-proposal", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "u1",
      isError: true,
      error: "no plan has been proposed for this session yet",
    });
  });

  it("serves the captured plan file through the confined reader", async () => {
    const f = fixture();
    f.bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    await settled();
    expect(f.reads).toEqual([{ root: "/sessions/lineage", absPath: PLAN_ABS }]);
    expect(f.sent[0]).toEqual({
      type: "host_uri_result",
      id: "u1",
      content: "# plan",
      contentType: "text/markdown",
    });
  });

  it("prefers the validated snapshot while a gate holds the plan", async () => {
    const f = fixture();
    f.bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    f.setSnapshot({ text: "<html>validated</html>", sourceHash: "a".repeat(64) });
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    await settled();
    expect(f.reads).toHaveLength(0);
    expect(f.sent[0]).toMatchObject({ content: "<html>validated</html>" });
  });

  it("maps a confined-read failure to an error result naming the reason", async () => {
    const f = fixture();
    f.bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    f.setRead({ ok: false, reason: "outside" });
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({ isError: true, error: "the plan file could not be read (outside)" });
  });

  it("answers unreadable when the record is gone", async () => {
    const f = fixture();
    f.bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    f.setPlanRoot(null);
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({ isError: true, error: "the plan file could not be read (unreadable)" });
  });

  it("refuses unknown schemes and resources, and any write", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("u1", "local://x/y.md"), f.send);
    f.bridge.route("t1", uriRequestFrame("u2", "omp-ui://settings"), f.send);
    f.bridge.route("t1", uriRequestFrame("u3", "omp-ui://plan", "write"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({ isError: true, error: 'omp-ui registers no scheme "local://"' });
    expect(f.sent[1]).toMatchObject({ isError: true, error: 'unknown omp-ui resource "settings"; available: plan, sessions, guide/dispatch, guide/vault, guide/browser-pane, openui/spec, openui/spec/cards, openui/spec/forms, openui/spec/functions, openui/spec/artifacts, openui/spec/examples, artifacts/spec' });
    expect(f.sent[2]).toMatchObject({ isError: true, error: "the omp-ui:// scheme is read-only" });
  });

  it("clears the plan when the live session changes identity (#374 rule)", () => {
    const f = fixture();
    f.bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    f.setCapabilitySession("session-a");
    // Same session id: nothing changed, the plan survives.
    f.bridge.noteFrame("t1", { type: "session_info_update", sessionId: "session-a" });
    expect(f.bridge.planPath("t1")).toBe(PLAN_ABS);
    // A different id: the plan belonged to the predecessor.
    f.bridge.noteFrame("t1", { type: "session_info_update", sessionId: "session-b" });
    expect(f.bridge.planPath("t1")).toBeNull();
  });
});

describe("HostBridge omp-ui://guide/* (#1656)", () => {
  it("serves session-aware Markdown guides for dispatch, vault, and browser-pane", async () => {
    const calls: Array<{ tabId: string; slug: string }> = [];
    const f = fixture({
      guide: (tabId, slug) => {
        calls.push({ tabId, slug });
        return { ok: true, content: `# Guide ${slug} for ${tabId}` };
      },
    });
    f.bridge.route("t1", uriRequestFrame("g1", "omp-ui://guide/dispatch"), f.send);
    f.bridge.route("t1", uriRequestFrame("g2", "omp-ui://guide/vault?v=1"), f.send);
    f.bridge.route("t2", uriRequestFrame("g3", "omp-ui://guide/browser-pane"), f.send);
    await settled();
    expect(calls).toEqual([
      { tabId: "t1", slug: "dispatch" },
      { tabId: "t1", slug: "vault" },
      { tabId: "t2", slug: "browser-pane" },
    ]);
    expect(f.sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "g1",
      content: "# Guide dispatch for t1",
      contentType: "text/markdown",
    });
    expect(f.sent[1]).toMatchObject({
      id: "g2",
      content: "# Guide vault for t1",
      contentType: "text/markdown",
    });
    expect(f.sent[2]).toMatchObject({
      id: "g3",
      content: "# Guide browser-pane for t2",
      contentType: "text/markdown",
    });
  });

  it("rejects unknown, bare, trailing-slash, and nested guide slugs", async () => {
    const f = fixture({
      guide: () => ({ ok: true, content: "unused" }),
    });
    f.bridge.route("t1", uriRequestFrame("g1", "omp-ui://guide/unknown"), f.send);
    f.bridge.route("t1", uriRequestFrame("g2", "omp-ui://guide"), f.send);
    f.bridge.route("t1", uriRequestFrame("g3", "omp-ui://guide/dispatch/extra"), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({
      isError: true,
      error: 'unknown guide "unknown"; available: dispatch, vault, browser-pane',
    });
    expect(f.sent[1]).toMatchObject({
      isError: true,
      error: 'unknown guide ""; available: dispatch, vault, browser-pane',
    });
    expect(f.sent[2]).toMatchObject({
      isError: true,
      error: 'unknown guide "dispatch/extra"; available: dispatch, vault, browser-pane',
    });
  });

  it("answers cleanly when guide dep is absent, refuses, throws, or is cancelled", async () => {
    const absent = fixture();
    absent.bridge.route("t1", uriRequestFrame("g1", "omp-ui://guide/dispatch"), absent.send);
    await settled();
    expect(absent.sent[0]).toMatchObject({
      isError: true,
      error: 'guide "dispatch" is not available in this session',
    });

    const refusing = fixture({
      guide: (_tabId, slug) =>
        slug === "vault"
          ? { ok: false, error: "no Obsidian vault guide is available in this session" }
          : (() => {
              throw new Error("boom");
            })(),
    });
    refusing.bridge.route("t1", uriRequestFrame("g2", "omp-ui://guide/vault"), refusing.send);
    refusing.bridge.route("t1", uriRequestFrame("g3", "omp-ui://guide/dispatch"), refusing.send);
    refusing.bridge.route("t1", uriRequestFrame("g4", "omp-ui://guide/dispatch", "write"), refusing.send);
    await settled();
    expect(refusing.sent).toContainEqual(
      expect.objectContaining({
        id: "g2",
        isError: true,
        error: "no Obsidian vault guide is available in this session",
      }),
    );
    expect(refusing.sent).toContainEqual(expect.objectContaining({ id: "g3", isError: true, error: "boom" }));
    expect(refusing.sent).toContainEqual(
      expect.objectContaining({ id: "g4", isError: true, error: "the omp-ui:// scheme is read-only" }),
    );

    let resolvePending!: (value: { ok: true; content: string }) => void;
    const cancelling = fixture({
      guide: () => new Promise((resolve) => {
        resolvePending = resolve;
      }),
    });
    cancelling.bridge.route("t1", uriRequestFrame("g5", "omp-ui://guide/dispatch"), cancelling.send);
    cancelling.bridge.route("t1", { type: "host_uri_cancel", id: "c-g5", targetId: "g5" }, cancelling.send);
    resolvePending({ ok: true, content: "late" });
    await settled();
    expect(cancelling.sent).toHaveLength(0);
  });
});

describe("HostBridge omp-ui://sessions", () => {
  const DAY_REFUSAL = "day must be a calendar date in YYYY-MM-DD form, for example 2026-10-06";

  function sessionRecord(patch: Partial<OwnedSessionRecord> = {}): OwnedSessionRecord {
    return {
      tabId: "tab-1",
      sessionId: "sess-1",
      lineageDir: "omp-ui--proj--11111111-2222-3333-4444-555555555555",
      projectCwd: "/abs/proj",
      worktree: null,
      planImplementationSource: null, experiment: null, fleet: null,
      launchedAt: new Date(2026, 9, 6, 9).toISOString(),
      mode: "rpc-ui",
      compactionMethod: null,
      approvalMode: null,
      serviceTier: null,
      model: null,
      thinkingLevel: null,
      advisor: false,
      advisorModel: null,
      subagentModels: null,
      proposedPlans: [],
      autoTitled: false,
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
      pinnedAtMs: null,
      settledAtMs: null,
      heldPrompt: null,
      scheduledPrompt: null,
      routine: null,
      pullRequests: [],
      autoSettleOnMerge: null,
      capabilityOverrides: null,
      private: false,
      chat: false,
      askSource: null,
      cachedTitle: "Ship the day index",
      cachedModified: new Date(2026, 9, 6, 10, 30).toISOString(),
      agentMode: "build",
      ...patch,
    };
  }

  function sessionsFixture(records: OwnedSessionRecord[] = [sessionRecord()]): {
    bridge: HostBridge;
    sent: RpcFrame[];
    send: (frame: RpcFrame) => void;
  } {
    const sessions: SessionsResourceDeps = {
      records: () => records,
      projects: () => [],
      locate: async () => ({ where: "missing" }),
      now: () => new Date(2026, 9, 6, 12),
    };
    const sent: RpcFrame[] = [];
    return { bridge: new HostBridge({ ...fixtureDeps(), sessions }), sent, send: (frame) => sent.push(frame) };
  }

  async function read(f: { bridge: HostBridge; sent: RpcFrame[]; send: (frame: RpcFrame) => void }, url: string): Promise<RpcFrame> {
    const id = `u${f.sent.length + 1}`;
    f.bridge.route("t1", uriRequestFrame(id, url), f.send);
    await vi.waitFor(() => expect(f.sent.find((frame) => frame.id === id)).toBeDefined());
    return f.sent.find((frame) => frame.id === id) as RpcFrame;
  }

  it("answers that the index is off when no sessions deps are wired", async () => {
    const f = fixture();
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://sessions"), f.send);
    f.bridge.route("t1", uriRequestFrame("u2", "omp-ui://sessions/x/summary"), f.send);
    await settled();
    for (const id of ["u1", "u2"]) {
      expect(f.sent.find((frame) => frame.id === id)).toMatchObject({
        type: "host_uri_result",
        isError: true,
        error: "the session index is not available in this session",
      });
    }
  });

  it("refuses an impossible day as an error result", async () => {
    const f = sessionsFixture();
    expect(await read(f, "omp-ui://sessions?day=2026-02-30")).toMatchObject({
      type: "host_uri_result",
      isError: true,
      error: DAY_REFUSAL,
    });
  });

  it("serves the requested day's index as markdown, ignoring other query keys", async () => {
    const f = sessionsFixture();
    const frame = await read(f, "omp-ui://sessions?day=2026-10-06&x=1");
    expect(frame).toMatchObject({ type: "host_uri_result", contentType: "text/markdown" });
    expect(frame.isError).toBeUndefined();
    const content = frame.content as string;
    expect(content.startsWith("# Sessions on 2026-10-06")).toBe(true);
    expect(content).toContain("Ship the day index");
  });

  it("defaults to now()'s local day without a query", async () => {
    const f = sessionsFixture();
    const frame = await read(f, "omp-ui://sessions");
    const content = frame.content as string;
    expect(content.startsWith("# Sessions on 2026-10-06")).toBe(true);
    expect(content).toContain("omp-ui://sessions/sess-1/summary");
  });

  it("refuses an unknown session id", async () => {
    const f = sessionsFixture();
    expect(await read(f, "omp-ui://sessions/nope/summary")).toMatchObject({
      isError: true,
      error: 'no omp-ui session has id "nope"',
    });
  });

  it("serves a known session's summary, with the unavailable line when the transcript is missing", async () => {
    const f = sessionsFixture();
    const frame = await read(f, "omp-ui://sessions/sess-1/summary");
    expect(frame).toMatchObject({ type: "host_uri_result", contentType: "text/markdown" });
    const content = frame.content as string;
    expect(content).toContain("## Where it landed");
    expect(content).toContain("Summary unavailable: the transcript could not be read.");
  });
});

describe("HostBridge exactly-one-result discipline", () => {
  it("marks the id answered synchronously, before any await settles", () => {
    const f = fixture();
    // The renderer stub can answer the moment the frame reaches it: the
    // rpcSend fence must already see the id when route() returns.
    f.bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), f.send);
    expect(f.bridge.answeredIds("t1").has("u1")).toBe(true);
  });

  it("settles a cancel silently and answers nothing late", async () => {
    const sent: RpcFrame[] = [];
    // Executor form: the node tsconfig lib predates ES2024. The read must
    // still be pending when the cancel arrives — a settled answer would
    // already have left the pending map the cancel targets.
    const bridge = new HostBridge({
      ...fixtureDeps(),
      readPlanFile: () => new Promise<ConfinedPlanRead>(() => {}),
    });
    bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), (frame) => sent.push(frame));
    bridge.route("t1", { type: "host_uri_cancel", id: "c1", targetId: "u1" }, (frame) => sent.push(frame));
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(sent).toHaveLength(0);
    // The cancelled id stays fenced so the renderer stub cannot answer late.
    expect(bridge.answeredIds("t1").has("u1")).toBe(true);
  });

  it("answers once when a watchdog fires and ignores the late real answer", async () => {
    vi.useFakeTimers();
    const sent: RpcFrame[] = [];
    // Executor form (not Promise.withResolvers): the node tsconfig lib predates ES2024.
    let releaseRead: (read: ConfinedPlanRead) => void = () => {};
    const read = new Promise<ConfinedPlanRead>((resolve) => {
      releaseRead = resolve;
    });
    const bridge = new HostBridge({ ...fixtureDeps(), readPlanFile: () => read });
    // A plan read that blocks forever is the stuck case the watchdog exists for.
    bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), (frame) => sent.push(frame));
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "host_uri_result",
      id: "u1",
      isError: true,
      error: "omp-ui could not answer this request in time",
    });
    // The late real answer lands on a deleted pending entry — no second frame.
    releaseRead({ ok: true, text: "late", sourceHash: "b".repeat(64), bytes: 4 });
    vi.useRealTimers();
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(sent).toHaveLength(1);
  });

  it("abandons pending answers on forget without sending", async () => {
    vi.useFakeTimers();
    const sent: RpcFrame[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      // Executor form: the node tsconfig lib predates ES2024.
      readPlanFile: () => new Promise<ConfinedPlanRead>(() => {}),
    });
    bridge.noteFrame("t1", reviewFrame(PLAN_ABS));
    bridge.route("t1", uriRequestFrame("u1", "omp-ui://plan"), (frame) => sent.push(frame));
    bridge.forget("t1");
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS + 1_000);
    expect(sent).toHaveLength(0);
    expect(bridge.answeredIds("t1").size).toBe(0);
    expect(bridge.planPath("t1")).toBeNull();
  });

  it("routes nothing else and answers nothing else", () => {
    const f = fixture();
    expect(f.bridge.route("t1", { type: "agent_end" }, f.send)).toBe(false);
    expect(f.bridge.route("t1", { type: "response", id: "r1", success: true }, f.send)).toBe(false);
    expect(f.sent).toHaveLength(0);
    expect(f.bridge.answeredIds("t1").size).toBe(0);
  });

  it("caps the answered-id set at its bound (FIFO)", () => {
    const f = fixture();
    for (let i = 0; i < 600; i += 1) {
      f.bridge.route("t1", toolCallFrame(`h${i}`, "missing_tool", {}), f.send);
    }
    expect(f.bridge.answeredIds("t1").size).toBe(512);
    // The oldest evicted; the newest kept.
    expect(f.bridge.answeredIds("t1").has("h0")).toBe(false);
    expect(f.bridge.answeredIds("t1").has("h599")).toBe(true);
  });
});

function fixtureDeps(): HostBridgeDeps {
  return {
    readPlanFile: async () => ({ ok: false, reason: "unreadable" as const }),
    planSnapshot: () => null,
    planRoot: () => "/sessions/lineage",
    notify: () => "posted",
    capabilitySessionId: () => null,
    log: () => {},
  };
}

describe("HostBridge fleet tools (issue #899)", () => {
  const PROJECT = "/work/repo";
  const REPO_KEY = "github.com/acme/repo";
  const machine = (key: string, nickname: string | null): FleetMachine => ({
    key,
    nickname,
    status: "ready",
    error: null,
    preference: "normal",
    receivedAt: 1,
    address: key === LOCAL_MACHINE_KEY ? null : "10.0.0.5",
    sshReachable: null,
    maintenance: null,
    report: {
      instanceId: `inst-${key}`,
      label: key,
      version: "1.0.0",
      platform: "linux",
      arch: "x64",
      cpuCount: 8,
      cpuUtilization: 0.25,
      totalMemoryBytes: 100,
      availableMemoryBytes: 50,
      liveSessions: 1,
      runningTurns: 0,
      sampledAt: 1,
      projects: [
        { path: key === LOCAL_MACHINE_KEY ? PROJECT : `/remote/${key}/repo`, name: "repo", repositoryKey: REPO_KEY, headCommit: null, providerReady: true, advisor: false, advisorModel: null },
      ],
      user: null,
      projectRoots: [],
      os: null,
      packageManagers: null,
      ompVersion: null,
      ompPath: null,
      ompPinned: false,
      ompBelowMinimum: false,
      packageFormat: null,
      appLatestVersion: null,
      appUpdateStaged: false,
      modelFavorites: [],
    },
  });
  const MACHINES = [machine(LOCAL_MACHINE_KEY, null), machine("remote-b", "studio")];
  interface SplitBridgeOverrides {
    sessionDispatch?: Partial<SessionDispatchBridgeDeps>;
    projects?: Partial<ProjectBridgeDeps>;
    fleet?: Partial<FleetBridgeDeps>;
  }

  const splitBridge = (
    overrides: SplitBridgeOverrides = {},
  ): { bridge: HostBridge; sent: RpcFrame[]; logs: string[] } => {
    const sent: RpcFrame[] = [];
    const logs: string[] = [];
    const bridge = new HostBridge({
      ...fixtureDeps(),
      log: (line) => logs.push(line),
      sessionDispatch: {
        isAllowed: () => true,
        machines: async () => MACHINES,
        dispatch: async () => ({ batchId: null, outcomes: [] }),
        status: async () => "no sessions",
        send: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        finish: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        stop: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        settle: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        ...overrides.sessionDispatch,
      },
      projects: {
        isAllowed: () => true,
        list: async () => "Projects on this computer:\n- /work/repo (github.com/acme/repo)",
        add: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        ...overrides.projects,
      },
      fleet: {
        isAllowed: () => true,
        machines: async () => MACHINES,
        exec: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        execDetach: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        execPoll: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        projectManage: async () => ({ status: "refused", reason: "not wired in this fixture" }),
        update: async () => ({ kind: "refused", reason: "not wired in this fixture" }),
        ...overrides.fleet,
      },
    });
    return { bridge, sent, logs };
  };

  const fleetBridge = (fleet: Partial<FleetBridgeDeps>) => splitBridge({ fleet });
  const sessionBridge = (sessionDispatch: Partial<SessionDispatchBridgeDeps>) => splitBridge({ sessionDispatch });
  const projectBridge = (projects: Partial<ProjectBridgeDeps>) => splitBridge({ projects });

  it("answers fleet machines, session dispatch, and session status through split deps", async () => {
    const dispatched: Array<{ tabId: string; req: FleetDispatchRequest }> = [];
    const statusSelectors: unknown[] = [];
    const { bridge, sent, logs } = splitBridge({
      sessionDispatch: {
        dispatch: async (tabId, req) => {
          dispatched.push({ tabId, req });
          return {
            batchId: "batch-1",
            outcomes: [
              {
                dispatchId: "d-1",
                machineKey: LOCAL_MACHINE_KEY,
                projectCwd: PROJECT,
                status: "started",
                tabId: "new-tab",
                choice: { model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" },
              },
              { dispatchId: "d-2", machineKey: "remote-b", projectCwd: "/remote/remote-b/repo", status: "unknown", message: "remote connection lost" },
            ],
          };
        },
        status: async (sel, waitMs) => {
          statusSelectors.push({ sel, waitMs });
          return "- studio: Fix the flake: working";
        },
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("m1", FLEET_TOOLS[0], {}), send);
    await settled();
    bridge.route("t1", toolCallFrame("d1", SESSION_TOOLS[0], { prompt: "SECRET-PROMPT fix it", project: PROJECT, machines: ["this computer", "Studio"] }), send);
    await settled();
    bridge.route("t1", toolCallFrame("s1", SESSION_TOOLS[1], { batchId: "batch-1" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("s2", SESSION_TOOLS[1], { dispatchId: "d-1", waitMs: 30_000 }), send);
    await settled();

    expect(sent.map((frame) => frame.id)).toEqual(["m1", "d1", "s1", "s2"]);
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toContain("- studio: ready; CPU 25%; 50% memory free");
    expect(resultText(sent[0]!)).toContain(`${PROJECT} (${REPO_KEY})`);
    expect(dispatched).toEqual([
      {
        tabId: "t1",
        req: {
          prompt: "SECRET-PROMPT fix it",
          title: null,
          workspace: "worktree",
          planMode: false,
          targets: {
            kind: "explicit",
            picks: [
              { machineKey: LOCAL_MACHINE_KEY, projectCwd: PROJECT },
              { machineKey: "remote-b", projectCwd: "/remote/remote-b/repo" },
            ],
          },
        },
      },
    ]);
    const dispatchText = resultText(sent[1]!);
    expect(dispatchText).toContain("batch-1");
    expect(dispatchText).toContain("- this computer: started (tab new-tab; model openrouter/openai/gpt-5.6-luna, thinking low); dispatchId d-1");
    expect(dispatchText).toContain("- studio: unknown (remote connection lost); dispatchId d-2");
    expect(dispatchText).toContain("omp-ui_session_status");
    expect(statusSelectors).toEqual([
      { sel: { batchId: "batch-1" }, waitMs: 0 },
      { sel: { dispatchId: "d-1" }, waitMs: 30_000 },
    ]);
    expect(resultText(sent[2]!)).toBe("- studio: Fix the flake: working");
    // One line per dispatch: machine keys and statuses, never the prompt.
    expect(logs).toEqual([`omp-ui_session_dispatch from t1: ${LOCAL_MACHINE_KEY}=started, remote-b=unknown`]);
  });

  it("enforces call-time authorization across session, project, and fleet namespaces (#1629)", async () => {
    const dispatch = vi.fn();
    const add = vi.fn();
    const exec = vi.fn();
    const machines = vi.fn(async () => MACHINES);
    // Session-only tab: session + project allowed, fleet denied.
    const sessionOnly = splitBridge({
      sessionDispatch: { isAllowed: (tabId) => tabId === "t-session-only", dispatch, machines },
      projects: { isAllowed: (tabId) => tabId === "t-session-only", add },
      fleet: { isAllowed: () => false, exec, machines },
    });
    const send1 = (frame: RpcFrame): void => void sessionOnly.sent.push(frame);
    sessionOnly.bridge.route("t-session-only", toolCallFrame("f1", "omp-ui_fleet_machines", {}), send1);
    sessionOnly.bridge.route("t-session-only", toolCallFrame("f2", "omp-ui_fleet_exec", { machine: "studio", command: "id" }), send1);
    sessionOnly.bridge.route("t-denied", toolCallFrame("s1", "omp-ui_session_dispatch", { prompt: "go", project: PROJECT }), send1);
    sessionOnly.bridge.route("t-denied", toolCallFrame("p1", "omp-ui_project_list", {}), send1);
    sessionOnly.bridge.route("t-denied", toolCallFrame("p2", "omp-ui_project_add", { verb: "register", path: "/x" }), send1);
    await settled();

    const byId = new Map(sessionOnly.sent.map((frame) => [frame.id, frame]));
    expect([...byId.keys()].sort()).toEqual(["f1", "f2", "p1", "p2", "s1"]);
    for (const frame of sessionOnly.sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(resultText(byId.get("f1")!)).toBe("fleet host tools are not available in this session");
    expect(resultText(byId.get("f2")!)).toBe("fleet host tools are not available in this session");
    expect(resultText(byId.get("s1")!)).toBe("session dispatch tools are not available in this session");
    expect(resultText(byId.get("p1")!)).toBe("project tools are not available in this session");
    expect(resultText(byId.get("p2")!)).toBe("project tools are not available in this session");
    expect(dispatch).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
  });

  it("answers omp-ui_project_list and omp-ui_project_add through ProjectBridgeDeps (#1629)", async () => {
    const added: Array<{ tabId: string; args: ProjectAddToolArgs }> = [];
    const { bridge, sent, logs } = projectBridge({
      list: async () => "Projects on this computer:\n- /work/repo (github.com/acme/repo)",
      add: async (tabId, args) => {
        added.push({ tabId, args });
        return args.verb === "clone"
          ? { status: "accepted", path: "/work/cloned", headCommit: "abc123" }
          : { status: "refused", reason: "the user declined" };
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("pl", PROJECT_TOOLS[0], {}), send);
    await settled();
    bridge.route("t1", toolCallFrame("pa1", PROJECT_TOOLS[1], { verb: "clone", repositoryUrl: "https://github.com/acme/cloned" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("pa2", PROJECT_TOOLS[1], { verb: "register", path: "/work/other" }), send);
    await settled();

    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toContain("Projects on this computer:");
    expect(resultText(sent[1]!)).toBe("clone accepted: /work/cloned (HEAD abc123)");
    expect(resultText(sent[2]!)).toBe("refused — the user declined");
    expect(added).toEqual([
      { tabId: "t1", args: { verb: "clone", repositoryUrl: "https://github.com/acme/cloned", path: null } },
      { tabId: "t1", args: { verb: "register", repositoryUrl: null, path: "/work/other" } },
    ]);
    expect(logs).toEqual([
      "omp-ui_project_add from t1: clone accepted",
      "omp-ui_project_add from t1: register refused (the user declined)",
    ]);
  });

  it("forwards planMode and the checkout workspace to the dispatch dep (issue #942)", async () => {
    const dispatched: Array<{ tabId: string; req: FleetDispatchRequest }> = [];
    const { bridge, sent } = sessionBridge({
      dispatch: async (tabId, req) => {
        dispatched.push({ tabId, req });
        return {
          batchId: "batch-1",
          outcomes: [{ dispatchId: "d-1", machineKey: LOCAL_MACHINE_KEY, projectCwd: PROJECT, status: "started", tabId: "new-tab", choice: null }],
        };
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route(
      "t1",
      toolCallFrame("d1", SESSION_TOOLS[0], {
        prompt: "plan it",
        project: PROJECT,
        machines: ["this computer"],
        workspace: "checkout",
        planMode: true,
        model: "openrouter/openai/gpt-5.6-luna",
        thinkingLevel: "low",
      }),
      send,
    );
    await settled();

    expect(sent.map((frame) => frame.id)).toEqual(["d1"]);
    expect(sent[0]).not.toHaveProperty("isError");
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.req.planMode).toBe(true);
    expect(dispatched[0]!.req.workspace).toBe("checkout");
    expect(dispatched[0]!.req.model).toBe("openrouter/openai/gpt-5.6-luna");
    expect(dispatched[0]!.req.thinkingLevel).toBe("low");
  });

  it("auto-falls back omitted workspace to checkout on a non-git project and notes it in the reply (#1581)", async () => {
    const PLAIN = "/work/plain";
    const dispatched: Array<{ tabId: string; req: FleetDispatchRequest }> = [];
    const localWithPlain: FleetMachine = {
      ...MACHINES[0]!,
      report: {
        ...MACHINES[0]!.report!,
        projects: [
          ...MACHINES[0]!.report!.projects,
          {
            path: PLAIN,
            name: "plain",
            repositoryKey: null,
            headCommit: null,
            isGitRepo: false,
            providerReady: true,
            advisor: false,
            advisorModel: null,
          },
        ],
      },
    };
    const { bridge, sent } = sessionBridge({
      machines: async () => [localWithPlain, MACHINES[1]!],
      dispatch: async (tabId, req) => {
        dispatched.push({ tabId, req });
        return {
          batchId: null,
          outcomes: [{ dispatchId: "d-plain", machineKey: LOCAL_MACHINE_KEY, projectCwd: PLAIN, status: "started", tabId: "plain-tab", choice: null }],
        };
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("d-plain", SESSION_TOOLS[0], { prompt: "summarize docs", project: PLAIN }), send);
    await settled();

    expect(sent[0]).not.toHaveProperty("isError");
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.req.workspace).toBe("checkout");
    expect(resultText(sent[0]!)).toContain("tab plain-tab; project directory (not a git repo)");
  });

  it("answers strict refusals and a missing fleet/session dep as error results without dispatching", async () => {
    const dispatch = vi.fn(async (): Promise<FleetDispatchResult> => ({ batchId: null, outcomes: [] }));
    const { bridge, sent } = sessionBridge({ dispatch });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("a", FLEET_TOOLS[0], { extra: 1 }), send);
    bridge.route("t1", toolCallFrame("b", SESSION_TOOLS[0], { prompt: "   ", project: PROJECT }), send);
    bridge.route("t1", toolCallFrame("c", SESSION_TOOLS[0], { prompt: "go", project: PROJECT, machines: ["studio"], count: 2 }), send);
    bridge.route("t1", toolCallFrame("d", SESSION_TOOLS[0], { prompt: "go", project: PROJECT, machines: ["nowhere"] }), send);
    bridge.route("t1", toolCallFrame("e", SESSION_TOOLS[1], { batchId: "x", dispatchId: "y" }), send);
    bridge.route("t1", toolCallFrame("f", "omp-ui_fleet_launch", {}), send);
    const bare = new HostBridge(fixtureDeps());
    bare.route("t1", toolCallFrame("g", FLEET_TOOLS[0], {}), send);
    bridge.route("t1", toolCallFrame("h", SESSION_TOOLS[0], { prompt: "go", project: PROJECT, machines: ["studio"], planMode: 1 }), send);
    bridge.route("t1", toolCallFrame("i", SESSION_TOOLS[0], { prompt: "go", project: PROJECT, machines: ["studio"], thinkingLevel: "Turbo" }), send);
    await settled();

    const byId = new Map(sent.map((frame) => [frame.id, frame]));
    expect([...byId.keys()].sort()).toEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
    for (const frame of sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(resultText(byId.get("a")!)).toBe('unknown argument "extra"');
    expect(resultText(byId.get("c")!)).toBe("give either machines or count, not both");
    expect(resultText(byId.get("d")!)).toBe('no fleet machine is named "nowhere"');
    expect(resultText(byId.get("e")!)).toBe("give exactly one of batchId or dispatchId");
    expect(resultText(byId.get("f")!)).toContain('unknown host tool "omp-ui_fleet_launch"');
    expect(resultText(byId.get("g")!)).toBe("fleet host tools are not available in this session");
    expect(resultText(byId.get("h")!)).toBe("planMode must be true or false");
    expect(resultText(byId.get("i")!)).toBe("thinkingLevel must be a thinking level word such as low or high, or auto");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("a slow dispatch that honors its deadline still answers before the watchdog", async () => {
    vi.useFakeTimers();
    // The SessionManager mapping hands SessionScheduler a 45 s deadline; a dep
    // honoring it settles every target (unknown) at that bound.
    const DEADLINE_MS = 45_000;
    const { bridge, sent } = sessionBridge({
      dispatch: () =>
        new Promise<FleetDispatchResult>((resolve) => {
          setTimeout(
            () =>
              resolve({
                batchId: null,
                outcomes: [{ dispatchId: "d-1", machineKey: "remote-b", projectCwd: "/remote/remote-b/repo", status: "unknown", message: "no answer before the deadline" }],
              }),
            DEADLINE_MS,
          );
        }),
    });
    bridge.route("t1", toolCallFrame("d1", SESSION_TOOLS[0], { prompt: "go", project: REPO_KEY, machines: ["studio"] }), (frame) => sent.push(frame));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toContain("- studio: unknown (no answer before the deadline); dispatchId d-1");
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS);
    expect(sent).toHaveLength(1);
  });

  it("answers exec as text: exit code, output, truncation marker, and refusals that are not errors (issue #901)", async () => {
    const execs: Array<{ tabId: string; args: unknown }> = [];
    const outcomes = [
      { status: "accepted", exitCode: 2, stdout: "Linux box\n", stderr: "warn\n", truncated: true, timedOut: false },
      { status: "accepted", exitCode: null, stdout: "partial", stderr: "", truncated: false, timedOut: true },
      { status: "refused", reason: 'studio holds fleet access "dispatch" on this machine; this call needs "full"' },
    ] as const;
    let next = 0;
    const { bridge, sent, logs } = fleetBridge({
      exec: async (tabId, args) => {
        execs.push({ tabId, args });
        return outcomes[next++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("x1", "omp-ui_fleet_exec", { machine: "studio", command: "SECRET-CMD uname -a", timeoutMs: 500 }), send);
    await settled();
    bridge.route("t1", toolCallFrame("x2", "omp-ui_fleet_exec", { machine: "studio", command: "sleep 99" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("x3", "omp-ui_fleet_exec", { machine: "studio", command: "id" }), send);
    await settled();

    expect(execs[0]).toEqual({ tabId: "t1", args: expect.objectContaining({ machine: "studio", command: "SECRET-CMD uname -a", timeoutMs: 500 }) });
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toBe("exit 2\n\nLinux box\n\n\nstderr:\nwarn\n\n\n[truncated]");
    expect(resultText(sent[1]!)).toBe("timed out\n\npartial");
    expect(resultText(sent[2]!)).toBe('refused — studio holds fleet access "dispatch" on this machine; this call needs "full"');
    // The command text belongs to the owner's audit log, never this one.
    expect(logs.join("\n")).not.toContain("SECRET-CMD");
    expect(logs[0]).toBe("omp-ui_fleet_exec from t1: studio exit=2");
  });

  it("refuses malformed exec and project arguments without calling the deps (issue #901)", async () => {
    const exec = vi.fn();
    const projectManage = vi.fn();
    const { bridge, sent } = fleetBridge({ exec, projectManage });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("a", "omp-ui_fleet_exec", { machine: "studio" }), send);
    bridge.route("t1", toolCallFrame("b", "omp-ui_fleet_exec", { machine: "studio", command: "ls", env: { X: "1" } }), send);
    bridge.route("t1", toolCallFrame("c", "omp-ui_fleet_project", { machine: "studio", verb: "delete" }), send);
    await settled();
    expect(sent).toHaveLength(3);
    for (const frame of sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(exec).not.toHaveBeenCalled();
    expect(projectManage).not.toHaveBeenCalled();
  });

  it("answers project accept and refusal as text (issue #901)", async () => {
    const results = [
      { status: "accepted", path: "/srv/repos/app", headCommit: "abc123" },
      { status: "refused", reason: "no project roots are declared on this machine" },
    ] as const;
    let next = 0;
    const { bridge, sent } = fleetBridge({ projectManage: async () => results[next++]! });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("p1", "omp-ui_fleet_project", { machine: "studio", verb: "clone", repositoryUrl: "https://github.com/acme/app" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("p2", "omp-ui_fleet_project", { machine: "studio", verb: "register", path: "/srv/repos/app" }), send);
    await settled();
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toBe("clone accepted: /srv/repos/app (HEAD abc123)");
    expect(resultText(sent[1]!)).toBe("refused — no project roots are declared on this machine");
  });

  describe("held project add call control (#1228, #1629)", () => {
    /** A project add dep that hands its control out and settles when the test says. */
    const held = () => {
      let control: HostCallControl | undefined;
      let finish: (outcome: FleetProjectManageOutcome) => void = () => {};
      const add: ProjectBridgeDeps["add"] = (_tabId, _args, c) => {
        control = c;
        const { promise, resolve } = Promise.withResolvers<FleetProjectManageOutcome>();
        finish = resolve;
        return promise;
      };
      return { add, control: () => control!, finish: (o: FleetProjectManageOutcome) => finish(o) };
    };
    const ARGS = { verb: "register", path: "/srv/repos/app" };

    it("a suspended request gets no watchdog answer, then answers when the dep resolves", async () => {
      vi.useFakeTimers();
      const h = held();
      const { bridge, sent } = projectBridge({ add: h.add });
      bridge.route("t1", toolCallFrame("p1", "omp-ui_project_add", ARGS), (frame) => sent.push(frame));
      await vi.advanceTimersByTimeAsync(0);
      h.control().suspendWatchdog();
      await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS * 3);
      expect(sent).toEqual([]);
      h.finish({ status: "accepted", path: "/srv/repos/app", headCommit: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(1);
      expect(resultText(sent[0]!)).toBe("register accepted: /srv/repos/app");
    });

    it("a rearmed request answers the watchdog error after the new delay and aborts the signal", async () => {
      vi.useFakeTimers();
      const h = held();
      const { bridge, sent } = projectBridge({ add: h.add });
      bridge.route("t1", toolCallFrame("p1", "omp-ui_project_add", ARGS), (frame) => sent.push(frame));
      await vi.advanceTimersByTimeAsync(0);
      h.control().suspendWatchdog();
      await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS * 2);
      h.control().rearmWatchdog(5_000);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ isError: true });
      expect(h.control().signal.aborted).toBe(true);
      h.finish({ status: "accepted", path: "/srv/repos/app", headCommit: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(1);
    });

    it("host_tool_cancel aborts the signal, and a later resolution sends nothing", async () => {
      const h = held();
      const { bridge, sent } = projectBridge({ add: h.add });
      const send = (frame: RpcFrame): void => void sent.push(frame);
      bridge.route("t1", toolCallFrame("p1", "omp-ui_project_add", ARGS), send);
      await settled();
      expect(h.control().signal.aborted).toBe(false);
      bridge.route("t1", { type: "host_tool_cancel", id: "cancel", targetId: "p1" }, send);
      expect(h.control().signal.aborted).toBe(true);
      // Every control method is inert once the call settled.
      h.control().rearmWatchdog(1);
      h.finish({ status: "accepted", path: "/srv/repos/app", headCommit: null });
      await settled();
      expect(sent).toEqual([]);
    });

    it("forget aborts a held call's signal", async () => {
      const h = held();
      const { bridge, sent } = projectBridge({ add: h.add });
      bridge.route("t1", toolCallFrame("p1", "omp-ui_project_add", ARGS), (frame) => sent.push(frame));
      await settled();
      bridge.forget("t1");
      expect(h.control().signal.aborted).toBe(true);
    });
  });

  it("answers a detached exec start with the execId and poll instructions, never logging the command (issue #905)", async () => {
    const starts: Array<{ tabId: string; args: unknown }> = [];
    const exec = vi.fn();
    const outcomes = [
      { status: "accepted", execId: "e-123" },
      { status: "refused", reason: "4 detached execs are already running on this machine; poll or cancel one first" },
    ] as const;
    let next = 0;
    const { bridge, sent, logs } = fleetBridge({
      exec,
      execDetach: async (tabId, args) => {
        starts.push({ tabId, args });
        return outcomes[next++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("x1", "omp-ui_fleet_exec", { machine: "studio", command: "SECRET-CMD dnf -y install rg", detach: true }), send);
    await settled();
    bridge.route("t1", toolCallFrame("x2", "omp-ui_fleet_exec", { machine: "studio", command: "SECRET-CMD again", detach: true }), send);
    await settled();

    expect(exec).not.toHaveBeenCalled();
    expect(starts[0]).toEqual({ tabId: "t1", args: expect.objectContaining({ machine: "studio", command: "SECRET-CMD dnf -y install rg", detach: true }) });
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(resultText(sent[0]!)).toBe(
      'detached exec started on studio: execId e-123. Poll omp-ui_fleet_exec_poll with machine "studio" and execId "e-123"; each poll waits up to 25 s. Do not start the command again.',
    );
    expect(resultText(sent[1]!)).toBe("refused — 4 detached execs are already running on this machine; poll or cancel one first");
    expect(logs).toEqual([
      "omp-ui_fleet_exec (detached) from t1: studio execId=e-123",
      "omp-ui_fleet_exec (detached) from t1: studio refused (4 detached execs are already running on this machine; poll or cancel one first)",
    ]);
    expect(logs.join("\n")).not.toContain("SECRET-CMD");
  });

  it("answers a poll per state with output blocks and the truncation line for running and finished (issue #905)", async () => {
    const base = { status: "accepted", execId: "e-1", exitCode: null, stdout: "", stderr: "", truncated: false } as const;
    const outcomes = [
      { ...base, state: "running", elapsedMs: 12_400, stdout: "Installing...", truncated: true },
      { ...base, state: "exited", exitCode: 0, elapsedMs: 61_600, stdout: "Complete!\n", stderr: "warn\n", truncated: true },
      { ...base, state: "exited", elapsedMs: 500, stderr: "spawn /bin/sh ENOENT" },
      { ...base, state: "timed-out", elapsedMs: 1_800_000 },
      { ...base, state: "cancelled", elapsedMs: 3_000, stdout: "partial" },
      { ...base, state: "revoked", elapsedMs: 9_000 },
      { status: "refused", reason: "no detached exec e-9 from desk on this machine" },
    ] as const;
    const polls: Array<{ tabId: string; args: unknown }> = [];
    let next = 0;
    const { bridge, sent, logs } = fleetBridge({
      execPoll: async (tabId, args) => {
        polls.push({ tabId, args });
        return outcomes[next++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    for (let i = 0; i < outcomes.length; i += 1) {
      bridge.route("t1", toolCallFrame(`p${i}`, "omp-ui_fleet_exec_poll", { machine: "studio", execId: i === 6 ? "e-9" : "e-1", ...(i === 0 ? { waitMs: 0 } : {}) }), send);
      await settled();
    }

    expect(polls[0]).toEqual({ tabId: "t1", args: { machine: "studio", execId: "e-1", cancel: false, waitMs: 0 } });
    expect(polls[1]).toEqual({ tabId: "t1", args: { machine: "studio", execId: "e-1", cancel: false, waitMs: null } });
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(sent.map(resultText)).toEqual([
      "running (12 s)\n\nInstalling...\n\n[earlier output not shown]",
      "exit 0 after 62 s\n\nComplete!\n\n\nstderr:\nwarn\n\n\n[truncated: earlier output dropped]",
      "exit null after 1 s\n\nstderr:\nspawn /bin/sh ENOENT",
      "timed out after 1800 s",
      "cancelled after 3 s\n\npartial",
      "revoked by the member's owner after 9 s",
      "refused — no detached exec e-9 from desk on this machine",
    ]);
    expect(logs).toEqual([
      "omp-ui_fleet_exec_poll from t1: studio e-1 running",
      "omp-ui_fleet_exec_poll from t1: studio e-1 exited",
      "omp-ui_fleet_exec_poll from t1: studio e-1 exited",
      "omp-ui_fleet_exec_poll from t1: studio e-1 timed-out",
      "omp-ui_fleet_exec_poll from t1: studio e-1 cancelled",
      "omp-ui_fleet_exec_poll from t1: studio e-1 revoked",
      "omp-ui_fleet_exec_poll from t1: studio e-9 refused (no detached exec e-9 from desk on this machine)",
    ]);
  });

  it("refuses malformed poll arguments without calling the deps (issue #905)", async () => {
    const execPoll = vi.fn();
    const { bridge, sent } = fleetBridge({ execPoll });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("a", "omp-ui_fleet_exec_poll", { machine: "studio", execId: " " }), send);
    bridge.route("t1", toolCallFrame("b", "omp-ui_fleet_exec_poll", { machine: "studio", execId: "e-1", waitMs: 25_001 }), send);
    bridge.route("t1", toolCallFrame("c", "omp-ui_fleet_exec_poll", { machine: "studio", execId: "e-1", cancel: "yes" }), send);
    await settled();
    expect(sent).toHaveLength(3);
    for (const frame of sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(sent.map(resultText)).toEqual([
      "execId must be a non-empty string",
      "waitMs must be a whole number from 0 to 25000",
      "cancel must be true or false",
    ]);
    expect(execPoll).not.toHaveBeenCalled();
  });

  it("renders each omp-ui_fleet_update answer kind as text and logs only machine/target/action/kind", async () => {
    const calls: Array<{ tabId: string; args: unknown }> = [];
    const answers = [
      {
        kind: "check",
        check: {
          target: "omp",
          installedVersion: "18.12.0",
          installPath: "/home/u/.local/bin/omp",
          latestVersion: "18.13.1",
          updateAvailable: true,
          belowMinimum: false,
          pinned: false,
        },
      },
      {
        kind: "check",
        check: {
          target: "omp",
          installedVersion: null,
          installPath: null,
          latestVersion: null,
          updateAvailable: false,
          belowMinimum: true,
          pinned: true,
        },
      },
      {
        kind: "check",
        check: {
          target: "app",
          currentVersion: "1.4.2",
          latestVersion: "1.4.3",
          format: "appimage",
          staged: false,
          installOnQuit: false,
          liveSessions: 2,
        },
      },
      {
        kind: "check",
        check: {
          target: "app",
          currentVersion: "1.4.3",
          latestVersion: "1.4.3",
          format: "deb",
          staged: true,
          installOnQuit: true,
          liveSessions: 0,
        },
      },
      { kind: "started", jobId: "job-77" },
      { kind: "applied", detail: "staged update armed; omp-ui applies it at its next quit" },
      { kind: "poll", state: "running", progress: { percent: 42, phase: "downloading" }, detail: null },
      { kind: "poll", state: "running", progress: { percent: null, phase: "verifying" }, detail: null },
      { kind: "poll", state: "running", progress: null, detail: null },
      { kind: "poll", state: "succeeded", progress: null, detail: "omp 18.12.0 → 18.13.1 at ~/.local/bin/omp" },
      { kind: "poll", state: "failed", progress: null, detail: "checksum mismatch" },
      { kind: "poll", state: "revoked", progress: null, detail: null },
      { kind: "refused", reason: "this computer updates itself from Settings → Updates" },
    ] as const;
    let next = 0;
    const { bridge, sent, logs } = fleetBridge({
      update: async (tabId, args) => {
        calls.push({ tabId, args });
        return answers[next++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    for (let i = 0; i < answers.length; i += 1) {
      const a = answers[i]!;
      const args =
        a.kind === "poll"
          ? { machine: "studio", target: "omp", action: "update" }
          : a.kind === "check" && a.check.target === "app"
            ? { machine: "studio", target: "app", action: a === answers[3] ? "apply" : "check" }
            : a.kind === "check"
              ? { machine: "studio", target: "omp", action: "check" }
              : a.kind === "applied"
                ? { machine: "studio", target: "app", action: "apply" }
                : a.kind === "refused"
                  ? { machine: "this computer", target: "omp", action: "check" }
                  : { machine: "studio", target: "omp", action: "update", version: i === 4 ? "18.13.1" : undefined };
      bridge.route("t1", toolCallFrame(`u${i}`, "omp-ui_fleet_update", args), send);
      await settled();
    }

    expect(calls[0]).toEqual({ tabId: "t1", args: { machine: "studio", target: "omp", action: "check", version: null } });
    expect(calls[4]).toEqual({ tabId: "t1", args: { machine: "studio", target: "omp", action: "update", version: "18.13.1" } });
    // Refusals are answers, not error frames — every frame here is text.
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(sent.map(resultText)).toEqual([
      ["omp on studio:", "- installed: 18.12.0 at /home/u/.local/bin/omp", "- latest: 18.13.1", "- update available"].join("\n"),
      ["omp on studio:", "- installed: unknown", "- latest: unknown", "- up to date", "- pinned by OMP_UI_OMP_PATH on that machine", "- below the minimum supported omp version"].join("\n"),
      ["omp-ui on studio:", "- current: 1.4.2", "- latest: 1.4.3", "- package format: appimage", "- update staged: no", "- live sessions: 2"].join("\n"),
      ["omp-ui on studio:", "- current: 1.4.3", "- latest: 1.4.3", "- package format: deb", "- update staged: yes (armed to apply at that machine's next quit)", "- live sessions: 0"].join("\n"),
      "maintenance job started on studio: jobId job-77. Poll omp-ui_fleet_update with the same arguments; do not start it twice.",
      "staged update armed; omp-ui applies it at its next quit",
      "running (downloading 42%)",
      "running (verifying)",
      "running",
      "succeeded: omp 18.12.0 → 18.13.1 at ~/.local/bin/omp",
      "failed: checksum mismatch",
      "revoked by the member's owner",
      "refused — this computer updates itself from Settings → Updates",
    ]);
    // The log line names machine, target/action, and answer kind only.
    expect(logs).toEqual([
      "omp-ui_fleet_update from t1: studio omp/check check",
      "omp-ui_fleet_update from t1: studio omp/check check",
      "omp-ui_fleet_update from t1: studio app/check check",
      "omp-ui_fleet_update from t1: studio app/apply check",
      "omp-ui_fleet_update from t1: studio omp/update started",
      "omp-ui_fleet_update from t1: studio app/apply applied",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: studio omp/update poll",
      "omp-ui_fleet_update from t1: this computer omp/check refused",
    ]);
  });

  it("refuses malformed update arguments without calling the deps", async () => {
    const update = vi.fn();
    const { bridge, sent } = fleetBridge({ update });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("a", "omp-ui_fleet_update", { machine: "studio", target: "omp" }), send);
    bridge.route("t1", toolCallFrame("b", "omp-ui_fleet_update", { machine: "studio", target: "other", action: "check" }), send);
    bridge.route("t1", toolCallFrame("c", "omp-ui_fleet_update", { machine: "studio", target: "omp", action: "apply" }), send);
    bridge.route("t1", toolCallFrame("d", "omp-ui_fleet_update", { machine: "studio", target: "app", action: "check", version: "v1.4" }), send);
    await settled();
    expect(sent).toHaveLength(4);
    for (const frame of sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(sent.map(resultText)).toEqual([
      "action must be check, update, or apply",
      "target must be omp or app",
      "the omp binary installs as it downloads; use action update",
      "a version belongs on action update, not check",
    ]);
    expect(update).not.toHaveBeenCalled();
  });

  it("answers omp-ui_session_send for each outcome, logs no message text, and never dispatches (issue #959)", async () => {
    const outcomes = [
      { status: "delivered" },
      { status: "queued", detail: "the session was not running; it is resuming and receives the message first" },
      { status: "refused", reason: "only the session that dispatched this work can send to it" },
    ] as const;
    const calls: Array<{ tabId: string; args: unknown }> = [];
    let next = 0;
    const dispatch = vi.fn(async (): Promise<FleetDispatchResult> => ({ batchId: null, outcomes: [] }));
    const machines = vi.fn(async () => MACHINES);
    const { bridge, sent, logs } = sessionBridge({
      dispatch,
      machines,
      send: async (tabId, args) => {
        calls.push({ tabId, args });
        return outcomes[next++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("x0", "omp-ui_session_send", { dispatchId: " d-1 ", message: "SECRET-FOLLOWUP rerun" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("x1", "omp-ui_session_send", { dispatchId: "d-2", message: "SECRET-FOLLOWUP rerun", mode: "steer" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("x2", "omp-ui_session_send", { dispatchId: "d-3", message: "SECRET-FOLLOWUP rerun" }), send);
    await settled();

    expect(calls).toEqual([
      { tabId: "t1", args: { dispatchId: "d-1", message: "SECRET-FOLLOWUP rerun", mode: "queue" } },
      { tabId: "t1", args: { dispatchId: "d-2", message: "SECRET-FOLLOWUP rerun", mode: "steer" } },
      { tabId: "t1", args: { dispatchId: "d-3", message: "SECRET-FOLLOWUP rerun", mode: "queue" } },
    ]);
    // Refusals are answers, not error frames.
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(sent.map(resultText)).toEqual([
      "delivered to dispatch d-1",
      "queued — the session was not running; it is resuming and receives the message first",
      "refused — only the session that dispatched this work can send to it",
    ]);
    expect(logs).toEqual([
      "omp-ui_session_send from t1: d-1 delivered",
      "omp-ui_session_send from t1: d-2 queued",
      "omp-ui_session_send from t1: d-3 refused",
    ]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(machines).not.toHaveBeenCalled();
  });

  it("answers omp-ui_session_stop and omp-ui_session_settle for each outcome, logging ids only (issue #1400)", async () => {
    const stopOutcomes = [
      { status: "stopped" },
      { status: "idle" },
      { status: "pending" },
      { status: "refused", reason: "only the session that dispatched this work can stop it" },
    ] as const;
    const settleOutcomes = [
      { status: "settled" },
      { status: "refused", reason: "the session is still working; stop it first" },
    ] as const;
    let nextStop = 0;
    let nextSettle = 0;
    const calls: Array<{ verb: string; tabId: string; dispatchId: string }> = [];
    const { bridge, sent, logs } = sessionBridge({
      stop: async (tabId, dispatchId) => {
        calls.push({ verb: "stop", tabId, dispatchId });
        return stopOutcomes[nextStop++]!;
      },
      settle: async (tabId, dispatchId) => {
        calls.push({ verb: "settle", tabId, dispatchId });
        return settleOutcomes[nextSettle++]!;
      },
    });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("s0", "omp-ui_session_stop", { dispatchId: " d-1 " }), send);
    await settled();
    bridge.route("t1", toolCallFrame("s1", "omp-ui_session_stop", { dispatchId: "d-2" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("s2", "omp-ui_session_stop", { dispatchId: "d-3" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("s3", "omp-ui_session_stop", { dispatchId: "d-4" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("t0", "omp-ui_session_settle", { dispatchId: "e-1" }), send);
    await settled();
    bridge.route("t1", toolCallFrame("t1x", "omp-ui_session_settle", { dispatchId: "e-2" }), send);
    await settled();

    expect(calls).toEqual([
      { verb: "stop", tabId: "t1", dispatchId: "d-1" },
      { verb: "stop", tabId: "t1", dispatchId: "d-2" },
      { verb: "stop", tabId: "t1", dispatchId: "d-3" },
      { verb: "stop", tabId: "t1", dispatchId: "d-4" },
      { verb: "settle", tabId: "t1", dispatchId: "e-1" },
      { verb: "settle", tabId: "t1", dispatchId: "e-2" },
    ]);
    for (const frame of sent) expect(frame).not.toHaveProperty("isError");
    expect(sent.map(resultText)).toEqual([
      "stopped: stopped",
      "stopped: idle",
      "stopped: pending",
      "refused — only the session that dispatched this work can stop it",
      "settled",
      "refused — the session is still working; stop it first",
    ]);
    expect(logs).toEqual([
      "omp-ui_session_stop from t1: d-1 stopped",
      "omp-ui_session_stop from t1: d-2 idle",
      "omp-ui_session_stop from t1: d-3 pending",
      "omp-ui_session_stop from t1: d-4 refused",
      "omp-ui_session_settle from t1: e-1 settled",
      "omp-ui_session_settle from t1: e-2 refused",
    ]);
  });

  it("refuses malformed stop and settle arguments without calling the deps", async () => {
    const stop = vi.fn();
    const settle = vi.fn();
    const { bridge, sent } = sessionBridge({ stop, settle });
    const send = (frame: RpcFrame): void => void sent.push(frame);
    bridge.route("t1", toolCallFrame("a", "omp-ui_session_stop", { dispatchId: "d-1", landedOn: "x" }), send);
    bridge.route("t1", toolCallFrame("b", "omp-ui_session_stop", { dispatchId: "  " }), send);
    bridge.route("t1", toolCallFrame("c", "omp-ui_session_settle", {}), send);
    bridge.route("t1", toolCallFrame("d", "omp-ui_session_settle", { dispatchId: 7 }), send);
    await settled();
    expect(sent).toHaveLength(4);
    for (const frame of sent) expect(frame).toMatchObject({ type: "host_tool_result", isError: true });
    expect(sent.map(resultText)).toEqual([
      'unknown argument "landedOn"',
      "dispatchId must be a non-empty string",
      "dispatchId must be a non-empty string",
      "dispatchId must be a non-empty string",
    ]);
    expect(stop).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });
});

const vaultFixtures: Array<{ root: string; bridge: HostBridge }> = [];
afterEach(() => {
  for (const f of vaultFixtures.splice(0)) {
    for (const tabId of ["t1", "t2"]) f.bridge.forget(tabId);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

function vaultFixture(overrides: Partial<VaultBridgeDeps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-host-vault-"));
  const vaultRoot = path.join(root, "vault-a");
  const otherRoot = path.join(root, "vault-b");
  for (const folder of [vaultRoot, otherRoot]) {
    fs.mkdirSync(path.join(folder, "omp-ui", "Project"), { recursive: true });
    fs.mkdirSync(path.join(folder, "Reference"));
    fs.writeFileSync(path.join(folder, "omp-ui", "Project", "Source.md"), "---\r\nowner: human\r\n---\r\n# Source\r\n\r\nOriginal body.\r\n");
    fs.writeFileSync(path.join(folder, "Reference", "Target.md"), "# Target\nUseful reference.\n");
  }
  let registry: VaultRegistry = {
    vaults: [
      { name: "A", path: vaultRoot, homeFolder: "omp-ui/", allowWritesOutsideHome: false },
      { name: "B", path: otherRoot, homeFolder: "omp-ui/", allowWritesOutsideHome: false },
    ],
    defaultWriteVault: "A",
  };
  let context: VaultTabContext | null = { projectName: "Project", project: { key: null, folder: "Project", indexTitle: "Project Index", legacy: null }, pinnedVault: null, lineage: "019a38bf-bbaa-7111-8123-123456789abc" };
  const logs: string[] = [];
  const sent: RpcFrame[] = [];
  const deps: VaultBridgeDeps = {
    context: () => context,
    registry: () => registry,
    guard: () => ({ home: path.join(root, "home"), userData: path.join(root, "data"), agentDir: path.join(root, "agent"), sessionsRoot: path.join(root, "sessions"), archiveRoot: path.join(root, "archive") }),
    obsidianList: async () => [{ id: "0123456789abcdef", path: fs.realpathSync.native(vaultRoot), open: true }],
    appVersion: "test-765",
    now: () => new Date(2026, 9, 6, 12),
    mainLog: (line) => logs.push(line),
    ...overrides,
  };
  const bridge = new HostBridge({ ...fixtureDeps(), vault: deps });
  vaultFixtures.push({ root, bridge });
  let nextId = 0;
  function call(action: string, args: unknown, tabId = "t1"): Promise<RpcFrame> {
    const id = `vault-${++nextId}`;
    // The desktop tsconfig lib predates ES2024 Promise.withResolvers.
    return new Promise((resolve) => {
      bridge.route(tabId, toolCallFrame(id, `omp-ui_vault_${action}`, args), (frame) => {
        sent.push(frame);
        resolve(frame);
      });
    });
  }
  return { root, vaultRoot, otherRoot, bridge, logs, sent, call,
    setRegistry: (value: VaultRegistry) => { registry = value; },
    registry: () => registry,
    setContext: (value: VaultTabContext | null) => { context = value; },
  };
}

function isResultRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resultText(frame: RpcFrame): string {
  if (!isResultRecord(frame.result) || !Array.isArray(frame.result.content)) throw new Error("missing result content");
  return frame.result.content.flatMap((item) => isResultRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []).join("\n");
}

function resultDetails(frame: RpcFrame): VaultToolDetails {
  if (!isResultRecord(frame.result)) throw new Error("missing result");
  const details = parseVaultDetails(frame.result.details);
  if (details === null) throw new Error("missing vault details");
  return details;
}

function resultHash(frame: RpcFrame): string {
  const hash = resultDetails(frame).baseHash;
  if (hash === undefined) throw new Error("missing baseHash");
  return hash;
}

const SOURCE = "omp-ui/Project/Source.md";

describe("HostBridge knowledge vault real filesystem dispatch", () => {
  it("dispatches all ten tools, chains returned hashes, and preserves foreign frontmatter", async () => {
    const f = vaultFixture();
    const search = await f.call("search", { query: "Useful reference" });
    expect(resultDetails(search)).toMatchObject({ action: "search", vaultName: "A", vaultId: "0123456789abcdef", matchedFiles: 1, path: null });
    expect(resultText(search)).toContain("Reference/Target.md");
    const read = await f.call("read", { path: "Target" });
    expect(resultDetails(read)).toMatchObject({ path: "Reference/Target.md", createdByOmpUi: false });
    expect(resultText(read)).toContain("Useful reference.\n");
    const list = await f.call("list", {});
    expect(resultText(list)).toContain(SOURCE);
    expect(resultText(list)).not.toContain("Reference/Target.md");
    const created = await f.call("create", { title: "new finding", body: "# New Finding\n\nFinding body.", tags: ["decision"] });
    expect(created.isError).not.toBe(true);
    expect(resultDetails(created)).toMatchObject({ path: "omp-ui/Project/New Finding.md", indexNotePath: "omp-ui/Project/Project Index.md", createdByOmpUi: true });
    expect(fs.readFileSync(path.join(f.vaultRoot, "omp-ui/Project/Project Index.md"), "utf8")).toContain("- [[omp-ui/Project/New Finding|New Finding]]\n");
    const appended = await f.call("append", { path: SOURCE, text: "Added detail.  \n" });
    expect(appended.isError).not.toBe(true);
    const edited = await f.call("edit", { path: SOURCE, content: "# Source\n\nChanged body.\n", baseHash: resultHash(appended) });
    expect(edited.isError).not.toBe(true);
    expect(resultDetails(edited).diff).toContain("Changed body.");
    const linked = await f.call("link", { path: SOURCE, to: "Target", baseHash: resultHash(edited) });
    expect(linked.isError).not.toBe(true);
    expect(resultDetails(linked).diff).toContain("- [[Target]]");
    const renamed = await f.call("rename", { path: "omp-ui/Project/New Finding.md", to: "Renamed Finding", baseHash: resultHash(created) });
    expect(renamed.isError).not.toBe(true);
    expect(resultDetails(renamed)).toMatchObject({ action: "rename", path: "omp-ui/Project/Renamed Finding.md", movedFrom: "omp-ui/Project/New Finding.md" });
    const deleted = await f.call("delete", { path: "omp-ui/Project/Renamed Finding.md", baseHash: resultHash(renamed) });
    expect(deleted.isError).not.toBe(true);
    expect(resultDetails(deleted)).toMatchObject({ action: "delete", deletedPath: "omp-ui/Project/Renamed Finding.md" });
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Renamed Finding.md"))).toBe(false);
    const partOne = await f.call("create", { title: "Part One", body: "one" });
    const partTwo = await f.call("create", { title: "Part Two", body: "two" });
    const merged = await f.call("refactor", {
      into: "Whole Thing", content: "merged body\n",
      sources: [{ path: resultDetails(partOne).path, baseHash: resultHash(partOne) }, { path: resultDetails(partTwo).path, baseHash: resultHash(partTwo) }],
    });
    expect(merged.isError).not.toBe(true);
    expect(resultDetails(merged)).toMatchObject({ action: "refactor", path: "omp-ui/Project/Whole Thing.md", deletedSources: ["omp-ui/Project/Part One.md", "omp-ui/Project/Part Two.md"] });
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Part One.md"))).toBe(false);
    const bytes = fs.readFileSync(path.join(f.vaultRoot, SOURCE));
    expect(bytes.toString()).toMatch(/^---\r\nowner: human\r\n---\r\n/);
    expect(resultHash(linked)).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { search: 1, read: 1, list: 1, create: 3, append: 1, edit: 1, link: 1, rename: 1, delete: 1, refactor: 1 } });
    expect(f.logs).toEqual([
      "[vault] A create omp-ui/Project/New Finding.md", `[vault] A append ${SOURCE}`,
      `[vault] A edit ${SOURCE}`, `[vault] A link ${SOURCE}`,
      "[vault] A rename omp-ui/Project/Renamed Finding.md", "[vault] A delete omp-ui/Project/Renamed Finding.md",
      "[vault] A create omp-ui/Project/Part One.md", "[vault] A create omp-ui/Project/Part Two.md",
      "[vault] A refactor omp-ui/Project/Whole Thing.md",
    ]);
  });

  it("returns image content without inventing markdown ownership", async () => {
    const f = vaultFixture();
    const data = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    fs.mkdirSync(path.join(f.vaultRoot, "Images"));
    fs.writeFileSync(path.join(f.vaultRoot, "Images", "Diagram.png"), data);
    const image = await f.call("read", { path: "Diagram.png" });
    expect(image).toMatchObject({ result: { content: [
      { type: "text", text: expect.stringContaining("Images/Diagram.png") },
      { type: "image", data: data.toString("base64"), mimeType: "image/png" },
    ] } });
    expect(resultDetails(image)).toMatchObject({ path: "Images/Diagram.png", createdByOmpUi: null });
    expect(f.logs).toEqual([]);
  });

  it("creates normally while Plan is enabled and supports project:false without an Index", async () => {
    const f = vaultFixture();
    f.bridge.noteFrame("t1", { type: "extension_ui_request", method: "setStatus", statusKey: PLAN_STATUS_KEY, statusText: JSON.stringify({ enabled: true, planAbsPath: PLAN_ABS }) });
    expect(f.bridge.planPath("t1")).toBe(PLAN_ABS);
    const created = await f.call("create", { title: "Shared Note", body: "Shared body", project: false });
    expect(created.isError).not.toBe(true);
    expect(resultDetails(created)).toMatchObject({ path: "omp-ui/Shared Note.md" });
    expect(resultDetails(created).indexNotePath).toBeUndefined();
    expect(fs.readFileSync(path.join(f.vaultRoot, "omp-ui/Shared Note.md"), "utf8")).not.toContain("project:");
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Project Index.md"))).toBe(false);
  });

  it("logs notes adopted into a keyed project's folder", async () => {
    const f = vaultFixture();
    f.setContext({
      projectName: "app",
      project: { key: "acme/app", folder: "Acme/app", indexTitle: "app Index", legacy: { suffixed: "app-acme", plain: "app" } },
      pinnedVault: null,
      lineage: "lineage",
    });
    fs.mkdirSync(path.join(f.vaultRoot, "omp-ui", "app-acme"));
    fs.writeFileSync(path.join(f.vaultRoot, "omp-ui", "app-acme", "Old.md"), "---\nomp-ui: true\n---\nbody\n");
    const created = await f.call("create", { title: "Fresh", body: "Fresh body" });
    expect(created.isError).not.toBe(true);
    expect(resultDetails(created).adopted).toEqual(["omp-ui/Acme/app/Old.md"]);
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui", "Acme", "app", "Old.md"))).toBe(true);
    expect(f.logs).toEqual([
      "[vault] A create omp-ui/Acme/app/Fresh.md",
      "[vault] A create adopted 1 notes into omp-ui/Acme/app",
    ]);
  });

  it("uses explicit vault, then pin, then default and snapshots selection across setup", async () => {
    const f = vaultFixture();
    f.setContext({ projectName: "Project", project: { key: null, folder: "Project", indexTitle: "Project Index", legacy: null }, pinnedVault: "B", lineage: "lineage" });
    expect(resultDetails(await f.call("read", { path: SOURCE })).vaultName).toBe("B");
    expect(resultDetails(await f.call("read", { path: SOURCE, vault: "A" })).vaultName).toBe("A");
    const broken = await f.call("create", { title: "x", body: "x", vault: "Unknown" });
    expect(resultText(broken)).toBe('unknown vault "Unknown"; registered: A, B');
    expect(f.logs.at(-1)).toBe('[vault] Unknown create refused: unknown vault "Unknown"; registered: A, B');
    f.setContext({ projectName: "Project", project: { key: null, folder: "Project", indexTitle: "Project Index", legacy: null }, pinnedVault: "Removed", lineage: "lineage" });
    expect(resultText(await f.call("read", { path: SOURCE }))).toBe('this project\'s knowledge home names vault "Removed", which is no longer registered; registered: A, B');
    f.setContext(null);
    expect(resultText(await f.call("read", { path: SOURCE }))).toBe("this session's record is gone");
    f.setContext({ projectName: null, project: { key: null, folder: "Project", indexTitle: "Project Index", legacy: null }, pinnedVault: null, lineage: "lineage" });
    f.setRegistry({ vaults: [], defaultWriteVault: null });
    expect(resultText(await f.call("read", { path: SOURCE }))).toBe("no vault is registered; add one in Settings, Knowledge vault");
  });

  it("reports absent integration and counts only exact known names", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("known", "omp-ui_vault_read", { path: "x" }), f.send);
    f.bridge.route("t1", toolCallFrame("unknown", "omp-ui_vault_write", {}), f.send);
    f.bridge.route("t1", toolCallFrame("notify", "omp-ui_notify", { message: "ok" }), f.send);
    await settled();
    expect(resultText(f.sent[0])).toBe("the knowledge vault is not available in this session");
    expect(resultText(f.sent[1])).toContain('unknown host tool "omp-ui_vault_write"');
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { read: 1 } });
    f.bridge.forget("t1");
  });

  it.each([
    ["search", [], "arguments"], ["search", { query: " " }, "query"],
    ["search", { query: "x", limit: 0 }, "limit"], ["search", { query: "x", limit: 51 }, "limit"],
    ["search", { query: "x", limit: 1.5 }, "limit"], ["search", { query: "x", limit: "1" }, "limit"],
    ["read", { path: " " }, "path"], ["read", { path: SOURCE, vault: null }, "vault"],
    ["list", { folder: [] }, "folder"], ["create", { title: "x" }, "body"],
    ["create", { title: " ", body: "x" }, "title"], ["create", { title: "x", body: "x", tags: [1] }, "tags"],
    ["create", { title: "x", body: "x", project: "false" }, "project"],
    ["append", { path: SOURCE, text: null }, "text"], ["edit", { path: SOURCE, content: "x", baseHash: null }, "baseHash"],
    ["edit", { path: SOURCE, content: [] }, "content"], ["link", { path: SOURCE, to: " " }, "to"],
    ["rename", { path: " ", to: "x" }, "path"], ["rename", { path: SOURCE, to: " " }, "to"],
    ["rename", { path: SOURCE, to: "x", baseHash: 7 }, "baseHash"],
    ["delete", { path: " " }, "path"], ["delete", { path: SOURCE, baseHash: [] }, "baseHash"],
    ["refactor", { content: "x", sources: [{ path: "A.md", baseHash: "h" }] }, "into"],
    ["refactor", { into: "X", content: 3, sources: [{ path: "A.md", baseHash: "h" }] }, "content"],
    ["refactor", { into: "X", content: "x" }, "sources"],
    ["refactor", { into: "X", content: "x", sources: [] }, "sources"],
    ["refactor", { into: "X", content: "x", sources: ["x"] }, "sources item"],
    ["refactor", { into: "X", content: "x", sources: [{}] }, "sources item path"],
    ["refactor", { into: "X", content: "x", sources: [{ path: " ", baseHash: "h" }] }, "sources item path"],
    ["refactor", { into: "X", content: "x", sources: [{ path: "A.md", baseHash: 5 }] }, "sources item baseHash"],
    ["refactor", { into: "X", content: "x", sources: [{ path: "A.md", baseHash: "h" }], baseHash: 5 }, "baseHash"],
    ["refactor", { into: "X", content: "x", sources: [{ path: "A.md", baseHash: "h" }], tags: [1] }, "tags"],
    ["refactor", { into: "X", content: "x", sources: [{ path: "A.md", baseHash: "h" }], project: 1 }, "project"],
  ] satisfies Array<[string, unknown, string]>)("checks %s arguments without mutation or logging values", async (action, args, field) => {
    const f = vaultFixture();
    const before = fs.readFileSync(path.join(f.vaultRoot, SOURCE));
    const result = await f.call(action, args);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain(`omp-ui_vault_${action} requires ${field} (`);
    expect(fs.readFileSync(path.join(f.vaultRoot, SOURCE))).toEqual(before);
    expect(f.bridge.vaultCallCounts().t1).toEqual({ [action]: 1 });
  });
});

describe("HostBridge vault authorization and safety", () => {
  it("requires an exact canonical token scoped to tab and vault, not a title fallback or case fold", async () => {
    const f = vaultFixture();
    const read = await f.call("read", { path: "Source" });
    const hash = resultHash(read);
    expect(resultDetails(read).path).toBe(SOURCE);
    for (const [source, vault, tabId] of [
      ["Source", "A", "t1"], ["omp-ui/Project/source.md", "A", "t1"],
      [SOURCE, "B", "t1"], [SOURCE, "A", "t2"],
    ]) {
      const result = await f.call("edit", { path: source, vault, content: "refused", baseHash: hash }, tabId);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("first; omp-ui_vault_edit needs the baseHash");
    }
    const edited = await f.call("edit", { path: "  omp-ui\\Project\\Source  ", content: "Authorized body.\n", baseHash: hash });
    expect(edited.isError).not.toBe(true);
    const linked = await f.call("link", { path: SOURCE, to: "Target", baseHash: resultHash(edited) });
    expect(linked.isError).not.toBe(true);
  });

  it("distinguishes no read, missing hash, stale latest-read hash, and changed disk bytes", async () => {
    const f = vaultFixture();
    const first = await f.call("edit", { path: SOURCE, content: "x", baseHash: "f".repeat(64) });
    expect(resultText(first)).toContain(`read ${SOURCE} first;`);
    const read = await f.call("read", { path: SOURCE });
    const beforeMissing = fs.readFileSync(path.join(f.vaultRoot, SOURCE));
    const missing = await f.call("link", { path: SOURCE, to: "Target" });
    expect(missing.isError).toBe(true);
    expect(fs.readFileSync(path.join(f.vaultRoot, SOURCE))).toEqual(beforeMissing);
    fs.appendFileSync(path.join(f.vaultRoot, SOURCE), "Disk change.\n");
    const before = fs.readFileSync(path.join(f.vaultRoot, SOURCE));
    const changed = await f.call("edit", { path: SOURCE, content: "x", baseHash: resultHash(read) });
    expect(resultText(changed)).toContain(`${SOURCE} changed since you read it; read it again before editing`);
    expect(fs.readFileSync(path.join(f.vaultRoot, SOURCE))).toEqual(before);
    const latest = await f.call("read", { path: SOURCE });
    const stale = await f.call("edit", { path: SOURCE, content: "x", baseHash: resultHash(read) });
    expect(resultText(stale)).toContain(`baseHash is not from your latest read of ${SOURCE}; read it again`);
    expect((await f.call("edit", { path: SOURCE, content: "latest body", baseHash: resultHash(latest) })).isError).not.toBe(true);
  });

  it("updates append/create tokens but never authorizes the incidental Index write", async () => {
    const f = vaultFixture();
    const appended = await f.call("append", { path: SOURCE, text: "No read necessary." });
    expect((await f.call("edit", { path: SOURCE, content: "chained", baseHash: resultHash(appended) })).isError).not.toBe(true);
    const created = await f.call("create", { title: "New Note", body: "created" });
    expect((await f.call("edit", { path: resultDetails(created).path, content: "chained create", baseHash: resultHash(created) })).isError).not.toBe(true);
    const index = "omp-ui/Project/Project Index.md";
    const indexHash = createHash("sha256").update(fs.readFileSync(path.join(f.vaultRoot, index))).digest("hex");
    expect(resultText(await f.call("edit", { path: index, content: "no token", baseHash: indexHash }))).toContain(`read ${index} first`);
  });

  it("gates rename, delete, refactor sources, and a tokened into on the latest read", async () => {
    const f = vaultFixture();
    expect(resultText(await f.call("rename", { path: SOURCE, to: "Later" }))).toContain(`read ${SOURCE} first; omp-ui_vault_rename needs the baseHash`);
    expect(resultText(await f.call("delete", { path: SOURCE }))).toContain(`read ${SOURCE} first; omp-ui_vault_delete needs the baseHash`);
    const read = await f.call("read", { path: SOURCE });
    expect(resultText(await f.call("rename", { path: SOURCE, to: "Later", baseHash: "e".repeat(64) }))).toContain(`baseHash is not from your latest read of ${SOURCE}; read it again`);
    const first = await f.call("create", { title: "Gate One", body: "one" });
    const second = await f.call("create", { title: "Gate Two", body: "two" });
    fs.appendFileSync(path.join(f.vaultRoot, "omp-ui/Project/Gate Two.md"), "disk drift\n");
    const merged = await f.call("refactor", {
      into: "Gate Merged", content: "x\n",
      sources: [{ path: resultDetails(first).path, baseHash: resultHash(first) }, { path: resultDetails(second).path, baseHash: resultHash(second) }],
    });
    expect(merged.isError).toBe(true);
    expect(resultText(merged)).toContain("omp-ui/Project/Gate Two.md changed since you read it; read it again before merging");
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Gate One.md"))).toBe(true);
    const staleInto = await f.call("refactor", { into: resultDetails(first).path, content: "x\n", baseHash: "c".repeat(64), sources: [{ path: resultDetails(second).path, baseHash: resultHash(read) }] });
    expect(resultText(staleInto)).toContain(`baseHash is not from your latest read of ${resultDetails(first).path}; read it again`);
  });

  it("drops tokens for paths that no longer exist after rename, delete and refactor", async () => {
    const f = vaultFixture();
    const created = await f.call("create", { title: "Old Name", body: "body" });
    const renamed = await f.call("rename", { path: resultDetails(created).path, to: "New Name", baseHash: resultHash(created) });
    expect(renamed.isError).not.toBe(true);
    expect(resultText(await f.call("edit", { path: "omp-ui/Project/Old Name.md", content: "ghost", baseHash: resultHash(created) }))).toContain("read omp-ui/Project/Old Name.md first");
    expect((await f.call("edit", { path: "omp-ui/Project/New Name.md", content: "fresh body\n", baseHash: resultHash(renamed) })).isError).not.toBe(true);
    const deleted = await f.call("delete", { path: "omp-ui/Project/New Name.md", baseHash: resultHash(await f.call("read", { path: "omp-ui/Project/New Name.md" })) });
    expect(deleted.isError).not.toBe(true);
    expect(resultText(await f.call("rename", { path: "omp-ui/Project/New Name.md", to: "Ghost", baseHash: resultHash(renamed) }))).toContain("read omp-ui/Project/New Name.md first");
    const part = await f.call("create", { title: "Merged Away", body: "gone soon" });
    const merge = await f.call("refactor", { into: "Kept Whole", content: "whole\n", sources: [{ path: resultDetails(part).path, baseHash: resultHash(part) }] });
    expect(merge.isError).not.toBe(true);
    expect(resultText(await f.call("edit", { path: "omp-ui/Project/Merged Away.md", content: "ghost", baseHash: resultHash(part) }))).toContain("read omp-ui/Project/Merged Away.md first");
    expect((await f.call("edit", { path: resultDetails(merge).path, content: "chained whole\n", baseHash: resultHash(merge) })).isError).not.toBe(true);
  });

  it.each(["../outside", "/absolute.md", "C:\\outside.md", ".hidden/Note", "Reference/../Target", "omp-ui/.hidden/Note"])("refuses unsafe explicit source %s without changing the note", async (source) => {
    const f = vaultFixture();
    const before = fs.readFileSync(path.join(f.vaultRoot, SOURCE));
    expect((await f.call("read", { path: source })).isError).toBe(true);
    expect((await f.call("append", { path: source, text: "must not write" })).isError).toBe(true);
    expect(fs.readFileSync(path.join(f.vaultRoot, SOURCE))).toEqual(before);
    expect(fs.existsSync(path.join(f.root, "outside.md"))).toBe(false);
  });

  it("refuses vault escapes, home-to-sibling symlinks, and writes outside home", async () => {
    const f = vaultFixture();
    const outside = path.join(f.root, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "Note.md"), "Outside bytes");
    fs.symlinkSync(outside, path.join(f.vaultRoot, "Escape"), "dir");
    expect((await f.call("read", { path: "Escape/Note" })).isError).toBe(true);
    expect((await f.call("append", { path: "Escape/Note", text: "x" })).isError).toBe(true);
    const own = fs.readFileSync(path.join(f.vaultRoot, "Reference/Target.md"));
    const denied = await f.call("append", { path: "Reference/Target", text: "x" });
    expect(resultText(denied)).toContain("omp-ui writes only inside omp-ui/ in vault A; Reference/Target.md is outside it");
    expect(fs.readFileSync(path.join(f.vaultRoot, "Reference/Target.md"))).toEqual(own);
    fs.rmSync(path.join(f.vaultRoot, "omp-ui"), { recursive: true });
    fs.symlinkSync(path.join(f.vaultRoot, "Reference"), path.join(f.vaultRoot, "omp-ui"), "dir");
    expect((await f.call("create", { title: "No Escape", body: "x", project: false })).isError).toBe(true);
    expect(fs.existsSync(path.join(f.vaultRoot, "Reference/No Escape.md"))).toBe(false);
    expect(fs.readFileSync(path.join(outside, "Note.md"), "utf8")).toBe("Outside bytes");
  });

  it("checks removed roots without consuming quota and leaves notify and a later read usable", async () => {
    const f = vaultFixture();
    fs.renameSync(f.vaultRoot, `${f.vaultRoot}-mounted`);
    const failure = await f.call("create", { title: "No Root", body: "x" });
    expect(resultText(failure)).toContain("vault A is unreachable at its registered folder; check that the drive is mounted");
    expect(resultText(failure)).not.toContain(f.root);
    const notify: RpcFrame[] = [];
    f.bridge.route("t1", toolCallFrame("notify-after-failure", "omp-ui_notify", { message: "still alive" }), (frame) => notify.push(frame));
    expect(resultText(notify[0])).toBe("posted");
    fs.renameSync(`${f.vaultRoot}-mounted`, f.vaultRoot);
    expect((await f.call("read", { path: SOURCE })).isError).not.toBe(true);
    for (let i = 0; i < 25; i += 1) {
      expect(resultText(await f.call("edit", { path: SOURCE, content: "x" }))).not.toContain("write limit");
    }
    expect(resultText(await f.call("edit", { path: SOURCE, content: "x" }))).toContain("vault write limit reached");
  });

  it("never exposes a refused protected root and does not fall back to another vault", async () => {
    const f = vaultFixture({ guard: () => ({ home: os.tmpdir(), userData: os.tmpdir(), agentDir: "missing-agent", sessionsRoot: "missing-session", archiveRoot: "missing-archive" }) });
    const refused = await f.call("read", { path: SOURCE });
    expect(refused.isError).toBe(true);
    expect(resultText(refused)).toContain("omp-ui cannot use this vault: it is inside omp-ui's data folder");
    expect(resultText(refused)).not.toContain(f.root);
  });
});

function deferred<T>() {
  let resolveValue: ((value: T) => void) | undefined;
  // The desktop tsconfig lib predates ES2024 Promise.withResolvers.
  const promise = new Promise<T>((resolve) => { resolveValue = resolve; });
  return { promise, release: (value: T): void => {
    if (resolveValue === undefined) throw new Error("resolver was not initialized");
    resolveValue(value);
  } };
}

describe("HostBridge vault quota, diagnostics, and cancellation", () => {
  it("reserves 25 concurrent writes per tab before awaited setup, never 26", async () => {
    const lookup = deferred<ObsidianListEntry[]>();
    const reserved = deferred<void>();
    let lookups = 0;
    const f = vaultFixture({ obsidianList: () => {
      lookups += 1;
      if (lookups === 25) reserved.release(undefined);
      return lookup.promise;
    } });
    const requests = Array.from({ length: 26 }, (_, i) => f.call("create", { title: `Concurrent ${i}`, body: "body", project: false }));
    await reserved.promise;
    // Only 25 calls reach the awaited lookup: reservation was synchronous.
    expect(lookups).toBe(25);
    lookup.release([]);
    const results = await Promise.all(requests);
    expect(results.filter((result) => result.isError !== true)).toHaveLength(25);
    const refused = results.filter((result) => result.isError === true);
    expect(refused).toHaveLength(1);
    expect(resultText(refused[0])).toContain("vault write limit reached for this turn (25); continue in the next turn");
    expect(f.logs).toHaveLength(26);
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { create: 26 } });
    expect((await f.call("create", { title: "Other Tab", body: "body", project: false }, "t2")).isError).not.toBe(true);
  });

  it("counts post-reservation refusals, resets only quota on turn_start, and clears all state on forget", async () => {
    const f = vaultFixture();
    const read = await f.call("read", { path: SOURCE });
    for (let i = 0; i < 25; i += 1) {
      expect(resultText(await f.call("link", { path: SOURCE, to: "Target" }))).toContain("needs the baseHash");
    }
    expect(resultText(await f.call("edit", { path: SOURCE, content: "x", baseHash: resultHash(read) }))).toContain("write limit");
    f.bridge.noteFrame("t1", { type: "turn_start" });
    const edited = await f.call("edit", { path: SOURCE, content: "token survived the turn", baseHash: resultHash(read) });
    expect(edited.isError).not.toBe(true);
    const snapshot = f.bridge.vaultCallCounts();
    expect(snapshot).toEqual({ t1: { read: 1, link: 25, edit: 2 } });
    snapshot.t1.read = 999;
    snapshot.extra = { create: 123 };
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { read: 1, link: 25, edit: 2 } });
    f.bridge.forget("t1");
    expect(f.bridge.vaultCallCounts()).toEqual({});
    expect(f.bridge.answeredIds("t1").size).toBe(0);
    expect(resultText(await f.call("edit", { path: SOURCE, content: "forgotten", baseHash: resultHash(edited) }))).toContain(`read ${SOURCE} first`);
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { edit: 1 } });
  });

  it("does not charge malformed writes against the turn limit", async () => {
    const f = vaultFixture();
    for (let i = 0; i < 26; i += 1) await f.call("create", { title: "Malformed" });
    for (let i = 0; i < 25; i += 1) {
      expect(resultText(await f.call("edit", { path: SOURCE, content: "missing token" }))).toContain("needs the baseHash");
    }
    expect(resultText(await f.call("edit", { path: SOURCE, content: "missing token" }))).toContain("write limit");
  });

  it("ignores unknown fields and logs only one-line identity or controlled refusal without body/diff/secrets", async () => {
    const f = vaultFixture();
    const secret = `sk-${"a".repeat(25)}`;
    const created = await f.call("create", { title: "Logged Note", body: "PRIVATE_BODY_MARKER", extra: secret });
    expect(created.isError).not.toBe(true);
    const edit = await f.call("edit", { path: resultDetails(created).path, content: "PRIVATE_DIFF_MARKER", baseHash: resultHash(created), unknown: "PRIVATE_UNKNOWN_MARKER" });
    expect(edit.isError).not.toBe(true);
    const refusal = await f.call("append", { path: SOURCE, text: `Do not store ${secret}` });
    expect(resultText(refusal)).toContain("openai-key secret shape");
    expect(resultText(refusal)).not.toContain(secret);
    const injected = await f.call("create", { title: "unused", body: "PRIVATE_REFUSAL_MARKER", vault: "missing\r\nvault" });
    expect(injected.isError).toBe(true);
    expect(f.logs).toHaveLength(4);
    expect(f.logs[0]).toBe("[vault] A create omp-ui/Project/Logged Note.md");
    expect(f.logs[1]).toBe("[vault] A edit omp-ui/Project/Logged Note.md");
    expect(f.logs[2]).toContain("[vault] A append refused: refused: the text matches the openai-key secret shape;");
    expect(f.logs[3]).toContain("[vault] missing\\r\\nvault create refused: unknown vault");
    for (const line of f.logs) {
      expect(line).not.toMatch(/[\r\n]/);
      expect(line).not.toContain("PRIVATE_");
      expect(line).not.toContain(secret);
      expect(line).not.toContain(f.root);
    }
    expect(isResultRecord(created.result) && isResultRecord(created.result.details) && "extra" in created.result.details).toBe(false);
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { create: 2, edit: 1, append: 1 } });
  });

  it("uses a fixed setup exception reason instead of exposing dependency error bytes", async () => {
    const f = vaultFixture({ obsidianList: async () => { throw new Error("PRIVATE_NOTE_BYTES\nowner: secret"); } });
    const failed = await f.call("create", { title: "Setup Failure", body: "body" });
    expect(resultText(failed)).toBe("Vault A\n\nomp-ui could not complete the vault call (unexpected error)");
    expect(f.logs).toEqual(["[vault] A create refused: omp-ui could not complete the vault call (unexpected error)"]);
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Setup Failure.md"))).toBe(false);
  });

  it("keeps a registry and tab-context snapshot while obsidian setup is pending", async () => {
    const lookup = deferred<ObsidianListEntry[]>();
    const entered = deferred<void>();
    const f = vaultFixture({ obsidianList: () => { entered.release(undefined); return lookup.promise; } });
    const request = f.call("create", { title: "Snapshot Note", body: "snapshot" });
    await entered.promise;
    f.registry().vaults[0].name = "Changed";
    f.registry().vaults[0].path = f.otherRoot;
    f.setRegistry({ vaults: [], defaultWriteVault: null });
    f.setContext({ projectName: "Changed", project: { key: null, folder: "Other Project", indexTitle: "Other Project Index", legacy: null }, pinnedVault: "B", lineage: "other-lineage" });
    lookup.release([]);
    const created = await request;
    expect(created.isError).not.toBe(true);
    expect(resultDetails(created)).toMatchObject({ vaultName: "A", path: "omp-ui/Project/Snapshot Note.md" });
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Snapshot Note.md"))).toBe(true);
    expect(fs.existsSync(path.join(f.otherRoot, "omp-ui/Other Project/Snapshot Note.md"))).toBe(false);
  });

  it.each(["cancel", "forget", "watchdog"])("does not mutate or answer after %s during awaited setup", async (mode) => {
    const lookup = deferred<ObsidianListEntry[]>();
    const entered = deferred<void>();
    const f = vaultFixture({ obsidianList: () => { entered.release(undefined); return lookup.promise; } });
    const sent: RpcFrame[] = [];
    const send = (frame: RpcFrame): void => { sent.push(frame); };
    if (mode === "watchdog") vi.useFakeTimers();
    f.bridge.route("t1", toolCallFrame("awaited-setup", "omp-ui_vault_create", { title: "Cancelled Note", body: "must not write" }), send);
    expect(f.bridge.answeredIds("t1").has("awaited-setup")).toBe(true);
    await entered.promise;
    if (mode === "cancel") f.bridge.route("t1", { type: "host_tool_cancel", id: "cancel", targetId: "awaited-setup" }, send);
    else if (mode === "forget") f.bridge.forget("t1");
    else {
      await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS);
      expect(sent).toHaveLength(1);
      expect(resultText(sent[0])).toBe("omp-ui could not answer this request in time");
    }
    lookup.release([]);
    vi.useRealTimers();
    await settled();
    expect(sent).toHaveLength(mode === "watchdog" ? 1 : 0);
    expect(f.logs).toEqual([]);
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Cancelled Note.md"))).toBe(false);
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Project Index.md"))).toBe(false);
    if (mode === "forget") {
      expect(f.bridge.vaultCallCounts()).toEqual({});
      expect(f.bridge.answeredIds("t1").size).toBe(0);
    }
  });

  it("does not recreate forgotten maps or authorize a reused tab after old setup completes", async () => {
    const oldLookup = deferred<ObsidianListEntry[]>();
    const entered = deferred<void>();
    let lookups = 0;
    const f = vaultFixture({ obsidianList: () => {
      lookups += 1;
      if (lookups === 1) {
        entered.release(undefined);
        return oldLookup.promise;
      }
      return Promise.resolve([]);
    } });
    const sent: RpcFrame[] = [];
    f.bridge.route("t1", toolCallFrame("old-read", "omp-ui_vault_read", { path: SOURCE }), (frame) => sent.push(frame));
    await entered.promise;
    f.bridge.forget("t1");
    const fresh = await f.call("read", { path: "Reference/Target.md" });
    expect(fresh.isError).not.toBe(true);
    oldLookup.release([]);
    await settled();
    expect(sent).toEqual([]);
    expect(f.bridge.vaultCallCounts()).toEqual({ t1: { read: 1 } });
    const oldHash = createHash("sha256").update(fs.readFileSync(path.join(f.vaultRoot, SOURCE))).digest("hex");
    expect(resultText(await f.call("edit", { path: SOURCE, content: "old read must not authorize", baseHash: oldHash }))).toContain(`read ${SOURCE} first`);
  });

  it("cancels before awaited root setup without entering lookup or recreating forgotten state", async () => {
    let lookups = 0;
    const f = vaultFixture({ obsidianList: async () => { lookups += 1; return []; } });
    const sent: RpcFrame[] = [];
    f.bridge.route("t1", toolCallFrame("cancel-before-root", "omp-ui_vault_create", { title: "Never Created", body: "must not write" }), (frame) => sent.push(frame));
    f.bridge.route("t1", { type: "host_tool_cancel", id: "cancel", targetId: "cancel-before-root" }, (frame) => sent.push(frame));
    f.bridge.forget("t1");
    expect((await f.call("read", { path: SOURCE }, "t2")).isError).not.toBe(true);
    await settled();
    expect(lookups).toBe(1);
    expect(sent).toEqual([]);
    expect(f.bridge.vaultCallCounts()).toEqual({ t2: { read: 1 } });
    expect(f.logs).toEqual([]);
    expect(fs.existsSync(path.join(f.vaultRoot, "omp-ui/Project/Never Created.md"))).toBe(false);
  });

  it("reports filesystem exception code and relative destination, never the raw message or absolute path", async () => {
    const f = vaultFixture({ obsidianList: async () => {
      throw Object.assign(new Error("PRIVATE_BYTES at /absolute/registered/root"), { code: "EACCES", path: "/absolute/registered/root" });
    } });
    const failure = await f.call("append", { path: SOURCE, text: "body" });
    expect(resultText(failure)).toBe(`Vault A · ${SOURCE}\n\nomp-ui could not complete the vault call (EACCES: ${SOURCE})`);
    expect(f.logs).toEqual([`[vault] A append refused: omp-ui could not complete the vault call (EACCES: ${SOURCE})`]);
  });

  it("applies a fresh write toggle and permits a prospective missing home without widening create", async () => {
    const f = vaultFixture();
    const registry = f.registry();
    registry.vaults[0].allowWritesOutsideHome = true;
    expect((await f.call("append", { path: "Reference/Target", text: "allowed outside home" })).isError).not.toBe(true);
    registry.vaults[0].homeFolder = "Missing/Nested/";
    const created = await f.call("create", { title: "Missing Home", body: "body", project: false });
    expect(created.isError).not.toBe(true);
    expect(resultDetails(created).path).toBe("Missing/Nested/Missing Home.md");
    expect(fs.existsSync(path.join(f.vaultRoot, "Missing/Nested/Missing Home.md"))).toBe(true);
    const read = await f.call("read", { path: SOURCE });
    registry.vaults[0].allowWritesOutsideHome = false;
    const denied = await f.call("edit", { path: SOURCE, content: "must be denied", baseHash: resultHash(read) });
    expect(resultText(denied)).toContain("omp-ui writes only inside Missing/Nested/ in vault A;");
  });
});

describe("HostBridge routine authority (ADR-0100, U13, amended)", () => {
  const GOOD_ARGS = {
    name: "Gmail triage",
    instructions: "Summarize unread mail.",
    schedule: { kind: "cron", expr: "0 9 * * *" },
    timeZone: "America/New_York",
    projectCwd: "/home/user/project",
    mode: "build",
    allow: ["read"],
  };
  const ROUTINE_ID = "AbCdEfGhIjKlMnOpQrStUv";
  const storedRoutine: RoutineRecord = {
    id: ROUTINE_ID,
    name: "Gmail triage",
    instructions: "Summarize unread mail.",
    schedule: { kind: "cron", expr: "0 9 * * *" },
    timeZone: "America/New_York",
    destination: { projectCwd: "/home/user/project", workspace: "worktree" },
    mode: "build",
    model: null,
    thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null },
    toolPolicy: { allow: ["read"], deny: [], lastReviewedAt: "2026-11-23T00:00:00.000Z", reviewedCatalog: [] },
    scripts: { pre: "", post: "" },
    timeoutMinutes: null,
    notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    artifact: null,
    enabled: true,
    createdAt: "2026-11-23T00:00:00.000Z",
    nextRunAtMs: 1795000000000,
    lastRunAtMs: null,
    lastRunTabId: null,
    notices: [],
  };
  const routineState: RoutinesState = {
    enabled: true,
    machineLabel: "testbox",
    routines: [storedRoutine],
    runs: [
      {
        id: "run-row-1",
        routineId: ROUTINE_ID,
        routineName: "Gmail triage",
        firedAtMs: 1794000000000,
        scheduledForMs: 1794000000000,
        trigger: "clock",
        outcome: "on-time",
        tabId: "tab-9",
        reasonCode: null,
        missed: 0,
        pruned: false,
        staleCatalog: false,
      },
    ],
    activeRunTabId: null,
    activeRunTabIds: [],
    defaultWarnCostUsd: 2,
    defaultMaxCostUsd: 5,
  };
  const catalogSnapshot: RoutineCatalogSnapshot = {
    tools: [{ key: "read", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "Read files" }],
    staleServers: [],
    enumerationError: null,
    capturedAt: "2026-11-23T00:00:00.000Z",
  };
  const dryRunResult: RoutineDryRunResult = {
    routineId: ROUTINE_ID,
    nextFireAtMs: 1795000000000,
    compiled: {
      approvalMode: "always-ask",
      overlayEntries: { read: "allow" },
      deniedBuiltins: [],
      addedLater: [],
      missingFromCatalog: [],
      cliBypassToolsAllowed: [],
      cliBypassWarning: false,
      overlayYamlPreview: "",
      warnings: [],
    },
    warnCostUsd: 2,
    maxCostUsd: 5,
    staleServers: [],
    enumerationError: null,
    scripts: { pre: "", post: "" },
    timeoutMinutes: 30,
    notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
  };

  function routineFixture() {
    const sent: RpcFrame[] = [];
    const received: unknown[] = [];
    const deps: HostBridgeDeps = {
      readPlanFile: async () => ({ ok: false, reason: "unreadable" }),
      planSnapshot: () => null,
      planRoot: () => null,
      notify: () => "posted",
      capabilitySessionId: () => null,
      log: () => {},
      routines: {
        create: async (_tabId, args) => {
          received.push(args);
          return { id: ROUTINE_ID, name: "Gmail triage" };
        },
        update: async (_tabId, args) => {
          received.push(args);
          return { id: ROUTINE_ID, name: "Gmail triage", wasEnabled: true, enabled: args.enabled ?? false };
        },
        state: () => routineState,
        remove: (id) => {
          received.push({ removed: id });
          return { releasedSessions: 2 };
        },
        runNow: async (id) => {
          received.push({ ranNow: id });
          return { tabId: "run-tab-1", runId: "run-1" };
        },
        dryRun: async (req) => {
          received.push(req);
          return dryRunResult;
        },
        toolCatalog: async (projectCwd) => {
          received.push({ catalogFor: projectCwd });
          return catalogSnapshot;
        },
        testScript: async (input) => {
          received.push(input);
          return { kind: "ok", timedOut: false, exitCode: 0, stdout: "hi\n", stderr: "" };
        },
      },
    };
    return { bridge: new HostBridge(deps), sent, received, send: (frame: RpcFrame) => sent.push(frame) };
  }

  it("registers every routine tool when opts.routines and nothing older gains them", () => {
    const all = hostToolsDefinition({ vault: true, sessions: true, fleet: true, device: true, theme: true, issues: true, artifacts: true, routines: true });
    expect(all.filter((tool) => /routine/i.test(tool.name)).map((tool) => tool.name)).toEqual([
      "omp-ui_routines_create",
      "omp-ui_routines_update",
      "omp-ui_routines_list",
      "omp-ui_routines_remove",
      "omp-ui_routines_run_now",
      "omp-ui_routines_dry_run",
      "omp-ui_routines_tool_catalog",
      "omp-ui_routines_test_script",
    ]);
    // Every pre-amendment option set (and the default) registers no routine tool.
    expect(hostToolsDefinition().some((tool) => /routine/i.test(tool.name))).toBe(false);
    const legacy = hostToolsDefinition({ vault: true, sessions: true, fleet: true, device: true, theme: true, issues: true, artifacts: true, routines: false } as never);
    expect(legacy.some((tool) => /routine/i.test(tool.name))).toBe(false);
  });

  it("answers a well-formed create with the disabled-draft text and review link", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_create", GOOD_ARGS), f.send);
    await settled();
    // The service receives the validated narrow args, spend defaulted to inherit.
    expect(f.received).toHaveLength(1);
    expect(f.received[0]).toMatchObject({ ...GOOD_ARGS, model: null, thinkingLevel: null, warnUsd: null, maxUsd: null, timeoutMinutes: null });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    const text = resultText(f.sent[0]!);
    expect(text).toContain(`Created routine "Gmail triage" (id ${ROUTINE_ID}) as a disabled draft.`);
    expect(text).toContain(`[Review "Gmail triage" in Routines](omp-ui://routine/${ROUTINE_ID})`);
  });

  it("forwards custom and unlimited timeoutMinutes and rejects out-of-range values (#1290)", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_create", { ...GOOD_ARGS, timeoutMinutes: 0 }), f.send);
    f.bridge.route("t1", toolCallFrame("h2", "omp-ui_routines_create", { ...GOOD_ARGS, timeoutMinutes: 90 }), f.send);
    f.bridge.route("t1", toolCallFrame("h3", "omp-ui_routines_create", { ...GOOD_ARGS, timeoutMinutes: -1 }), f.send);
    f.bridge.route("t1", toolCallFrame("h4", "omp-ui_routines_create", { ...GOOD_ARGS, timeoutMinutes: 2000 }), f.send);
    await settled();
    expect(f.received).toHaveLength(2);
    expect(f.received[0]).toMatchObject({ timeoutMinutes: 0 });
    expect(f.received[1]).toMatchObject({ timeoutMinutes: 90 });
    const byId = (id: string) => f.sent.find((frame) => frame.id === id);
    expect(byId("h1")).not.toHaveProperty("isError");
    expect(byId("h2")).not.toHaveProperty("isError");
    expect(byId("h3")).toMatchObject({ id: "h3", isError: true });
    expect(JSON.stringify(byId("h3"))).toContain("timeoutMinutes");
    expect(byId("h4")).toMatchObject({ id: "h4", isError: true });
    expect(JSON.stringify(byId("h4"))).toContain("timeoutMinutes");
  });

  it("answers a well-formed update with the disabled warning and review link", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_update", { id: ROUTINE_ID, name: "Newer name" }), f.send);
    await settled();
    expect(f.received).toEqual([{ id: ROUTINE_ID, name: "Newer name" }]);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    const text = resultText(f.sent[0]!);
    expect(text).toContain(`Updated routine "Gmail triage" (id ${ROUTINE_ID}). This routine was enabled and is now disabled.`);
    expect(text).toContain(`[Review "Gmail triage" in Routines](omp-ui://routine/${ROUTINE_ID})`);
    expect(text).toContain("enable switch back on");
  });

  it("forwards notifications on create and leaf-merged notifications on update (#1294)", async () => {
    const f = routineFixture();
    f.bridge.route(
      "t1",
      toolCallFrame("h1", "omp-ui_routines_create", {
        ...GOOD_ARGS,
        notifications: { onComplete: true, agentMessage: true, onFail: true },
      }),
      f.send,
    );
    f.bridge.route(
      "t1",
      toolCallFrame("h2", "omp-ui_routines_update", {
        id: ROUTINE_ID,
        notifications: { onStart: true },
      }),
      f.send,
    );
    f.bridge.route(
      "t1",
      toolCallFrame("h3", "omp-ui_routines_update", {
        id: ROUTINE_ID,
        notifications: { onStart: "yes" },
      }),
      f.send,
    );
    await settled();
    expect(f.received).toHaveLength(2);
    expect(f.received[0]).toMatchObject({
      notifications: { onStart: false, onComplete: true, onFail: true, onApproval: false, agentMessage: true },
    });
    expect(f.received[1]).toEqual({ id: ROUTINE_ID, notifications: { onStart: true } });
    const byId = (id: string) => f.sent.find((frame) => frame.id === id);
    expect(byId("h1")).not.toHaveProperty("isError");
    expect(byId("h2")).not.toHaveProperty("isError");
    expect(byId("h3")).toMatchObject({ id: "h3", isError: true });
    expect(JSON.stringify(byId("h3"))).toContain("notifications.onStart");
  });

  it("refuses an update the parser rejects: id-only and bad ids never reach the service; explicit enabled arms (#1311)", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_update", { id: ROUTINE_ID }), f.send);
    f.bridge.route("t1", toolCallFrame("h2", "omp-ui_routines_update", { id: ROUTINE_ID, enabled: true }), f.send);
    f.bridge.route("t1", toolCallFrame("h3", "omp-ui_routines_update", { id: "short" }), f.send);
    f.bridge.route("t1", toolCallFrame("h4", "omp-ui_routines_update", { id: ROUTINE_ID, enabled: "yes" }), f.send);
    await settled();
    expect(f.received).toEqual([{ id: ROUTINE_ID, enabled: true }]);
    const byId = (id: string) => f.sent.find((frame) => frame.id === id);
    expect(JSON.stringify(byId("h1"))).toContain("routines_update refused");
    expect(JSON.stringify(byId("h1"))).toContain("at least one field");
    // An explicit arm lands enabled and says so instead of the disabled warning.
    expect(byId("h2")).not.toHaveProperty("isError");
    expect(resultText(byId("h2")!)).toContain("enabled and will fire on schedule");
    expect(JSON.stringify(byId("h3"))).toContain("id must be a routine id");
    expect(JSON.stringify(byId("h4"))).toContain("enabled must be a boolean");
  });

  it("refuses args the schema cannot express: an extra enabled or deny key never reaches the service", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h0", "omp-ui_routines_update", { id: ROUTINE_ID, scripts: { pre: "ok" }, toolPolicy: { allow: [], deny: ["bash"] } }), f.send);
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_create", { ...GOOD_ARGS, enabled: true }), f.send);
    f.bridge.route("t1", toolCallFrame("h2", "omp-ui_routines_create", { ...GOOD_ARGS, toolPolicy: { allow: [], deny: ["bash"], lastReviewedAt: "2026-01-01T00:00:00.000Z", reviewedCatalog: [] } }), f.send);
    await settled();
    expect(f.received).toEqual([]);
    expect(f.sent[0]).toMatchObject({ id: "h0", isError: true });
    expect(JSON.stringify(f.sent[0])).toContain("toolPolicy");
    expect(f.sent[1]).toMatchObject({ id: "h1", isError: true });
    expect(JSON.stringify(f.sent[1])).toContain("enabled");
    expect(f.sent[2]).toMatchObject({ id: "h2", isError: true });
  });

  it("answers list, remove, runNow, dryRun, toolCatalog and testScript through the service (#1311)", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("l1", "omp-ui_routines_list", {}), f.send);
    f.bridge.route("t1", toolCallFrame("l2", "omp-ui_routines_list", { id: ROUTINE_ID }), f.send);
    f.bridge.route("t1", toolCallFrame("r1", "omp-ui_routines_remove", { id: ROUTINE_ID }), f.send);
    f.bridge.route("t1", toolCallFrame("n1", "omp-ui_routines_run_now", { id: ROUTINE_ID }), f.send);
    f.bridge.route("t1", toolCallFrame("d1", "omp-ui_routines_dry_run", { kind: "saved", id: ROUTINE_ID }), f.send);
    f.bridge.route("t1", toolCallFrame("c1", "omp-ui_routines_tool_catalog", { projectCwd: "/home/user/project" }), f.send);
    f.bridge.route("t1", toolCallFrame("s1", "omp-ui_routines_test_script", { projectCwd: "/home/user/project", command: "echo hi" }), f.send);
    await settled();
    const byId = (id: string) => f.sent.find((frame) => frame.id === id);
    expect(byId("l1")).not.toHaveProperty("isError");
    expect(JSON.parse(resultText(byId("l1")!))).toMatchObject({ machineLabel: "testbox", activeRunTabId: null, activeRunTabIds: [] });
    const one = JSON.parse(resultText(byId("l2")!));
    expect(one.routine.id).toBe(ROUTINE_ID);
    expect(one.runs).toHaveLength(1);
    expect(one.activeRunTabId).toBeNull();
    expect(one.activeRunTabIds).toEqual([]);
    expect(resultText(byId("r1")!)).toContain("Deleted routine");
    expect(resultText(byId("r1")!)).toContain("2 surviving session");
    expect(f.received).toContainEqual({ removed: ROUTINE_ID });
    expect(byId("n1")).not.toHaveProperty("isError");
    expect(resultText(byId("n1")!)).toContain("run run-1 in session run-tab-1");
    expect(byId("d1")).not.toHaveProperty("isError");
    expect(JSON.parse(resultText(byId("d1")!))).toMatchObject({ routineId: ROUTINE_ID, timeoutMinutes: 30 });
    expect(f.received).toContainEqual({ kind: "saved", id: ROUTINE_ID });
    expect(byId("c1")).not.toHaveProperty("isError");
    expect(JSON.parse(resultText(byId("c1")!)).tools[0].key).toBe("read");
    expect(byId("s1")).not.toHaveProperty("isError");
    expect(JSON.parse(resultText(byId("s1")!))).toMatchObject({ kind: "ok", exitCode: 0, stdout: "hi\n" });
  });

  it("refuses malformed args on the new routine tools before the service sees them (#1311)", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("l1", "omp-ui_routines_list", { id: "short" }), f.send);
    f.bridge.route("t1", toolCallFrame("r1", "omp-ui_routines_remove", {}), f.send);
    f.bridge.route("t1", toolCallFrame("n1", "omp-ui_routines_run_now", { id: ROUTINE_ID, extra: 1 }), f.send);
    f.bridge.route("t1", toolCallFrame("d1", "omp-ui_routines_dry_run", { kind: "once" }), f.send);
    f.bridge.route("t1", toolCallFrame("c1", "omp-ui_routines_tool_catalog", {}), f.send);
    f.bridge.route("t1", toolCallFrame("s1", "omp-ui_routines_test_script", { projectCwd: "/home/user/project", command: "   " }), f.send);
    await settled();
    expect(f.received).toEqual([]);
    for (const id of ["l1", "r1", "n1", "d1", "c1", "s1"]) {
      expect(f.sent.find((frame) => frame.id === id)).toMatchObject({ id, isError: true });
    }
  });

  it("refuses a bad schedule or unknown zone with the thrown reason so the agent can retry", async () => {
    const f = routineFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_create", { ...GOOD_ARGS, schedule: { kind: "once", atMs: 1 } }), f.send);
    f.bridge.route("t1", toolCallFrame("h2", "omp-ui_routines_create", { ...GOOD_ARGS, timeZone: "Mars/Olympus" }), f.send);
    await settled();
    expect(f.received).toEqual([]);
    expect(JSON.stringify(f.sent[0])).toContain("schedule");
    expect(JSON.stringify(f.sent[1])).toContain("time zone");
  });

  it("refuses Plan-mode routines bound to an artifact on create and update before reaching the service (#1361)", async () => {
    const f = routineFixture();
    const artifact = {
      artifactId: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b",
      datasetIds: ["tickets"],
      autoApply: false,
    };
    f.bridge.route("t1", toolCallFrame("p1", "omp-ui_routines_create", { ...GOOD_ARGS, mode: "plan", artifact }), f.send);
    f.bridge.route("t1", toolCallFrame("p2", "omp-ui_routines_update", { id: ROUTINE_ID, mode: "plan", artifact }), f.send);
    await settled();
    expect(f.received).toEqual([]);
    const byId = (id: string) => f.sent.find((frame) => frame.id === id);
    expect(byId("p1")).toMatchObject({ id: "p1", isError: true });
    expect(JSON.stringify(byId("p1"))).toContain("Build mode");
    expect(byId("p2")).toMatchObject({ id: "p2", isError: true });
    expect(JSON.stringify(byId("p2"))).toContain("Build mode");
  });

  it("answers unavailable when the routines dep is absent and explains the review URI on read", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_routines_create", GOOD_ARGS), f.send);
    f.bridge.route("t1", uriRequestFrame("u1", `omp-ui://routine/${ROUTINE_ID}`), f.send);
    await settled();
    expect(JSON.stringify(f.sent[0])).toContain("routine tools are unavailable");
    expect(f.sent[1]).toMatchObject({ type: "host_uri_result", id: "u1", isError: true });
    expect(JSON.stringify(f.sent[1])).toContain("clickable chat links for the user");
  });
});

describe("HostBridge session secrets direct-call admission (ADR-0105)", () => {
  it("refuses indirect, nested, and replayed secret tool calls before reaching deps.secrets", async () => {
    const execSpy = vi.fn(async () => ({ ok: true as const, text: "exit code: 0" }));
    const httpSpy = vi.fn(async () => ({ ok: true as const, text: "status: 200" }));
    const sent: RpcFrame[] = [];
    const send = (frame: RpcFrame) => { sent.push(frame); };
    const bridge = new HostBridge({
      readPlanFile: async () => ({ ok: true, text: "# plan", sourceHash: "f".repeat(64), bytes: 6 }),
      planSnapshot: () => null,
      planRoot: () => "/sessions/lineage",
      notify: () => "posted",
      capabilitySessionId: () => null,
      log: () => {},
      secrets: { exec: execSpy, http: httpSpy },
    });
    const execArgs = { name: "tok", argv: ["echo", "ok"], deliver: "stdin" };
    const httpArgs = { name: "api", method: "GET", url: "https://api.example.com/v1", inject: { header: "Authorization", prefix: "Bearer " } };

    // Indirect (no root assistant toolCall frame observed).
    bridge.route("t1", toolCallFrame("s1", "omp-ui_secret_exec", execArgs), send);
    bridge.route("t1", toolCallFrame("s2", "omp-ui_secret_http", httpArgs), send);
    await settled();
    expect(execSpy).not.toHaveBeenCalled();
    expect(httpSpy).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ id: "s1", isError: true });
    expect(sent[1]).toMatchObject({ id: "s2", isError: true });

    // Direct root assistant toolCall is admitted once, then replay with same toolCallId is refused.
    bridge.route(
      "t1",
      { type: "message_start", message: { role: "assistant", content: [{ type: "toolCall", id: "tc-s3", name: "omp-ui_secret_exec", arguments: {} }] } },
      send,
    );
    bridge.route("t1", toolCallFrame("s3", "omp-ui_secret_exec", execArgs), send);
    await settled();
    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(sent[2]).not.toHaveProperty("isError");

    // Replay of consumed toolCallId is refused.
    bridge.route("t1", { ...toolCallFrame("s4", "omp-ui_secret_exec", execArgs), toolCallId: "tc-s3" }, send);
    await settled();
    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(sent[3]).toMatchObject({ id: "s4", isError: true });
  });
});

describe("HostBridge managed OpenUI artifacts (Phase 2 / #1583)", () => {
  it("stages managed omp-ui_render_ui drafts, permits declared Query(), and rejects Mutation() or undeclared Query()", async () => {
    const stageRender = vi.fn(async (...args: [Record<string, unknown>]) => {
      void args;
      return {
        draftId: "10000000-0000-4000-8000-000000000077",
        source: { sourceHash: "b".repeat(64) },
      };
    });
    const sent: RpcFrame[] = [];
    const send = (frame: RpcFrame) => { sent.push(frame); };
    const bridge = new HostBridge({
      readPlanFile: async () => ({ ok: true, text: "# plan", sourceHash: "f".repeat(64), bytes: 6 }),
      planSnapshot: () => null,
      planRoot: () => "/sessions/lineage",
      notify: () => "posted",
      capabilitySessionId: () => null,
      log: () => {},
      artifacts: {
        enabled: true,
        stageRender,
      } as unknown as NonNullable<HostBridgeDeps["artifacts"]>,
    });

    const managedArtifact = {
      protocolVersion: 1,
      stateSchema: "metrics-v1",
      initialState: { filter: "open" },
      datasets: [
        {
          id: "metrics",
          title: "Metrics",
          schema: "metrics-rows-v1",
          value: [{ name: "Latency", value: 42 }],
          provenance: {
            source: { kind: "manual", label: "Test" },
            method: { kind: "manual", description: "Seed" },
            refresh: { kind: "session", requiredSources: [] },
          },
        },
      ],
    };

    const emitDirect = (id: string, toolCallId: string, args: Record<string, unknown>) => {
      bridge.route(
        "t1",
        { type: "message_start", message: { role: "assistant", content: [{ type: "toolCall", id: toolCallId, name: "omp-ui_render_ui", arguments: args }] } },
        send,
      );
      bridge.route("t1", { ...toolCallFrame(id, "omp-ui_render_ui", args), toolCallId }, send);
    };

    // 1. Valid managed Query("metrics", ...) stages draft with format: "openui" and returns artifactDraft metadata
    const validUi = [
      'root = Card([CardHeader("Metrics"), tbl])',
      'rows = Query("metrics", {}, [])',
      'tbl = Table([Col("Name", rows.name)])',
    ].join("\n");
    emitDirect("u1", "tc-u1", { title: "Metrics", ui: validUi, artifact: managedArtifact });
    await settled();
    expect(stageRender).toHaveBeenCalledTimes(1);
    expect(stageRender.mock.calls[0]?.[0]).toMatchObject({ format: "openui", tabId: "t1", toolCallId: "tc-u1" });
    expect(sent[0]).toMatchObject({
      type: "host_tool_result",
      id: "u1",
      result: {
        details: {
          artifactDraft: { version: 1, draftId: "10000000-0000-4000-8000-000000000077", sourceHash: "b".repeat(64) },
        },
      },
    });

    // 2. Undeclared Query("secret", ...) is rejected before staging
    const undeclaredUi = [
      'root = Card([CardHeader("Bad"), tbl])',
      'rows = Query("secret", {}, [])',
      'tbl = Table([Col("Name", rows.name)])',
    ].join("\n");
    emitDirect("u2", "tc-u2", { title: "Bad", ui: undeclaredUi, artifact: managedArtifact });
    await settled();
    expect(stageRender).toHaveBeenCalledTimes(1);
    expect(sent[1]).toMatchObject({ id: "u2", isError: true });

    // 3. Mutation() is always rejected even with managed artifact
    const mutationUi = [
      'root = Card([CardHeader("Mut")])',
      'm = Mutation("metrics", {})',
    ].join("\n");
    emitDirect("u3", "tc-u3", { title: "Mut", ui: mutationUi, artifact: managedArtifact });
    await settled();
    expect(stageRender).toHaveBeenCalledTimes(1);
    expect(sent[2]).toMatchObject({ id: "u3", isError: true });
  });

  it("materializes file-backed datasets for managed omp-ui_render_ui drafts", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-bridge-openui-file-"));
    const sessionId = "10000000-0000-4000-8000-000000000055";
    const runtimeKey = "20000000-0000-4000-8000-000000000055";
    const owner = randomUUID();
    const stem = `2026-12-07T14-37-53-958Z_${sessionId}`;
    const transcript = path.join(root, `${stem}.jsonl`);
    fs.writeFileSync(transcript, `${JSON.stringify({ type: "session", id: sessionId })}\n`);
    const local = path.join(root, stem, "local");
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, "metrics.json"), JSON.stringify([{ name: "Latency", value: 42 }]));
    const service = new ArtifactService({
      registryFile: path.join(root, "registry.json"),
      artifactsRoot: path.join(root, "artifacts"),
      ownerInstanceId: () => owner,
      enabled: () => true,
      scriptsEnabled: () => true,
      resolveTarget: () => ({
        ownerInstanceId: owner,
        lineageDir: root,
        sessionId,
        runtimeKey,
        native: true,
        originContext: { kind: "chat" },
      }),
      sourcePath: async () => transcript,
      sources: () => [{ lineageDir: root }],
    });
    try {
      const sent: RpcFrame[] = [];
      const send = (frame: RpcFrame) => { sent.push(frame); };
      const bridge = new HostBridge({
        readPlanFile: async () => ({ ok: true, text: "# plan", sourceHash: "f".repeat(64), bytes: 6 }),
        planSnapshot: () => null,
        planRoot: () => root,
        notify: () => "posted",
        capabilitySessionId: () => sessionId,
        log: () => {},
        artifacts: service,
      });
      const validUi = [
        'root = Card([CardHeader("Metrics"), tbl])',
        'rows = Query("metrics", {}, [])',
        'tbl = Table([Col("Name", rows.name)])',
      ].join("\n");
      const authored = {
        title: "Metrics",
        ui: validUi,
        artifact: {
          protocolVersion: 1,
          stateSchema: "metrics-v1",
          initialState: {},
          datasets: [{
            id: "metrics",
            title: "Metrics",
            schema: "metrics-rows-v1",
            valueFile: "local://metrics.json",
            provenance: {
              source: { kind: "file", label: "Metrics", locator: "local://metrics.json" },
              method: { kind: "import", description: "Import metrics JSON" },
              refresh: { kind: "manual", requiredSources: [] },
            },
          }],
        },
      };
      const original = JSON.stringify(authored);
      bridge.route(
        "t1",
        { type: "message_start", message: { role: "assistant", content: [{ type: "toolCall", id: "tc-ou-file", name: "omp-ui_render_ui", arguments: authored }] } },
        send,
      );
      bridge.route("t1", { ...toolCallFrame("u-file", "omp-ui_render_ui", authored), toolCallId: "tc-ou-file" }, send);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).not.toHaveProperty("isError");
      expect(JSON.stringify(authored)).toBe(original);
      const frame = sent[0];
      if (!frame || typeof frame !== "object" || !("result" in frame)) throw new Error("Expected host_tool_result");
      const result = frame.result as { details?: { artifactDraft?: { draftId: string; sourceHash: string } } };
      const details = result.details?.artifactDraft;
      if (!details) throw new Error("Expected artifactDraft details");
      expect(details.sourceHash).toBe(artifactSourceHash(authored));
      const surface = service.resolveSurface({ draftId: details.draftId });
      expect(surface.datasets.metrics!.value).toEqual([{ name: "Latency", value: 42 }]);
    } finally {
      service.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses render_ui and render_html at call time when renderTools disallows them while artifact_capture still works (#1740)", async () => {
    const stageCapture = vi.fn(() => ({
      status: "captured" as const,
      captureId: "cap-1",
      artifactId: "art-1",
      refreshRequestId: "ref-1",
    }));
    const sent: RpcFrame[] = [];
    const send = (frame: RpcFrame) => { sent.push(frame); };
    const bridge = new HostBridge({
      readPlanFile: async () => ({ ok: true, text: "# plan", sourceHash: "f".repeat(64), bytes: 6 }),
      planSnapshot: () => null,
      planRoot: () => null,
      notify: () => "posted",
      capabilitySessionId: () => null,
      log: () => {},
      renderTools: {
        isUiAllowed: () => false,
        isHtmlAllowed: () => false,
      },
      artifacts: {
        enabled: true,
        stageRender: vi.fn(),
        stageCapture,
      } as never,
    });

    bridge.route(
      "t1",
      {
        type: "message_start",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "tc-u", name: "omp-ui_render_ui", arguments: { ui: 'root = Card([TextContent("hi")])' } },
            { type: "toolCall", id: "tc-h", name: "omp-ui_render_html", arguments: { title: "Demo", html: "<p>hi</p>" } },
            { type: "toolCall", id: "tc-c", name: "omp-ui_artifact_capture", arguments: { status: "failed", summary: "source down" } },
          ],
        },
      },
      send,
    );
    bridge.route("t1", { ...toolCallFrame("u-denied", "omp-ui_render_ui", { ui: 'root = Card([TextContent("hi")])' }), toolCallId: "tc-u" }, send);
    bridge.route("t1", { ...toolCallFrame("h-denied", "omp-ui_render_html", { title: "Demo", html: "<p>hi</p>" }), toolCallId: "tc-h" }, send);
    bridge.route("t1", { ...toolCallFrame("c-ok", "omp-ui_artifact_capture", { status: "failed", summary: "source down" }), toolCallId: "tc-c" }, send);
    await vi.waitFor(() => expect(sent).toHaveLength(3));

    const uiReply = sent.find((f) => (f as { id?: string }).id === "u-denied") as { isError?: boolean; result?: { content?: Array<{ text?: string }> } };
    expect(uiReply.isError).toBe(true);
    expect(uiReply.result?.content?.[0]?.text).toContain("OpenUI cards are disabled");

    const htmlReply = sent.find((f) => (f as { id?: string }).id === "h-denied") as { isError?: boolean; result?: { content?: Array<{ text?: string }> } };
    expect(htmlReply.isError).toBe(true);
    expect(htmlReply.result?.content?.[0]?.text).toContain("HTML artifacts are disabled");

    const capReply = sent.find((f) => (f as { id?: string }).id === "c-ok") as { isError?: boolean };
    expect(capReply.isError).toBeFalsy();
    expect(stageCapture).toHaveBeenCalledTimes(1);
  });
});

describe("HostBridge agent authoring tools (omp-ui_agents_*)", () => {
  function agentFixture(overrides: Partial<NonNullable<HostBridgeDeps["agents"]>> = {}) {
    const f = fixture();
    const received: { propose?: unknown[]; update?: unknown[]; list?: unknown[] } = { propose: [], update: [], list: [] };
    const deps: HostBridgeDeps = {
      readPlanFile: async () => ({ ok: false, reason: "unreadable" }),
      planSnapshot: () => null,
      planRoot: () => null,
      notify: () => "posted",
      capabilitySessionId: () => null,
      log: () => {},
      agents: {
        proposeCreate: async (tabId, args) => {
          received.propose!.push([tabId, args]);
          return overrides.proposeCreate
            ? await overrides.proposeCreate(tabId, args)
            : { ok: true as const };
        },
        update: async (tabId, args) => {
          received.update!.push([tabId, args]);
          return overrides.update
            ? await overrides.update(tabId, args)
            : { ok: true as const, agentId: args.agentId, name: args.name, revision: 4, state: "paused" as const, forcedPause: true };
        },
        list: async (tabId, args) => {
          received.list!.push([tabId, args]);
          return overrides.list
            ? await overrides.list(tabId, args)
            : [{ agentId: "agent-1", name: "Atlas", purpose: "p", instructions: "i", avatar: "A", modelId: null, thinkingLevel: null, timeZone: "UTC", revision: 3, state: "active" as const }];
        },
      },
    };
    return { ...f, bridge: new HostBridge(deps), received };
  }

  it("answers unavailable when the agents dep is absent", async () => {
    const f = fixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_list", {}), f.send);
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ id: "h1", isError: true });
    expect(resultText(f.sent[0]!)).toContain("persistent agent tools are unavailable");
  });

  it("stages a propose-create and answers with the review pointer", async () => {
    const f = agentFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_propose_create", { name: "Watcher", purpose: "Watch PRs" }), f.send);
    await settled();
    expect(f.received.propose).toHaveLength(1);
    const [tabId, args] = f.received.propose![0] as [string, { name: string }];
    expect(tabId).toBe("t1");
    expect(args.name).toBe("Watcher");
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toHaveProperty("isError");
    const text = resultText(f.sent[0]!);
    expect(text).toContain('Staged a proposal for agent "Watcher"');
    expect(text).toContain("the user must review and press Create in the Team view");
  });

  it("passes a propose-create refusal through verbatim", async () => {
    const f = agentFixture({ proposeCreate: async () => ({ ok: false as const, error: "Persistent Agents is disabled on this host" }) });
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_propose_create", { name: "Watcher" }), f.send);
    await settled();
    expect(f.sent[0]).toMatchObject({ id: "h1", isError: true });
    expect(resultText(f.sent[0]!)).toContain("Persistent Agents is disabled on this host");
  });

  it("refuses forbidden create fields by name", async () => {
    const f = agentFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_propose_create", { name: "Watcher", grants: [] }), f.send);
    await settled();
    expect(f.received.propose).toHaveLength(0);
    expect(f.sent[0]).toMatchObject({ id: "h1", isError: true });
    expect(resultText(f.sent[0]!)).toContain("grants");
  });

  it("reports the revision and the forced pause on a successful update", async () => {
    const f = agentFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_update", { name: "Atlas", agentId: "agent-1", expectedRevision: 3, purpose: "New" }), f.send);
    await settled();
    expect(f.received.update).toHaveLength(1);
    const text = resultText(f.sent[0]!);
    expect(text).toContain("revision 4");
    expect(text).toContain("the agent was paused");
    expect(text).toContain("resume it deliberately in Team");
  });

  it("passes a conflict reason through and never auto-retries", async () => {
    const f = agentFixture({ update: async () => ({ ok: false as const, error: "Revision conflict: the agent is at revision 7; re-list and retry only if the user confirms." }) });
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_update", { name: "Atlas", agentId: "agent-1", expectedRevision: 3 }), f.send);
    await settled();
    expect(f.received.update).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ id: "h1", isError: true });
    expect(resultText(f.sent[0]!)).toContain("revision 7");
  });

  it("passes a blocked reason through verbatim", async () => {
    const f = agentFixture({ update: async () => ({ ok: false as const, error: "Archived" }) });
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_update", { name: "Atlas", agentId: "agent-1", expectedRevision: 3 }), f.send);
    await settled();
    expect(resultText(f.sent[0]!)).toContain("Archived");
  });

  it("answers list as compact JSON of identity fields only", async () => {
    const f = agentFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_list", { agentId: "agent-1" }), f.send);
    await settled();
    expect(f.received.list).toEqual([["t1", { agentId: "agent-1" }]]);
    const parsed = JSON.parse(resultText(f.sent[0]!));
    expect(parsed).toEqual([
      { agentId: "agent-1", name: "Atlas", purpose: "p", instructions: "i", avatar: "A", modelId: null, thinkingLevel: null, timeZone: "UTC", revision: 3, state: "active" },
    ]);
  });

  it("refuses forbidden update fields by name", async () => {
    const f = agentFixture();
    f.bridge.route("t1", toolCallFrame("h1", "omp-ui_agents_update", { name: "Atlas", agentId: "agent-1", expectedRevision: 3, bindings: [] }), f.send);
    await settled();
    expect(f.received.update).toHaveLength(0);
    expect(f.sent[0]).toMatchObject({ id: "h1", isError: true });
    expect(resultText(f.sent[0]!)).toContain("bindings");
  });
});

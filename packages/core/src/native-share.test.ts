import { describe, expect, it, vi } from "vitest";
import { CH } from "./backend-channels";
import {
  GUEST_ALLOWED_EVENTS,
  GUEST_CONTROL_NOTIFIES,
  GUEST_MAX_MESSAGE_CHARS,
  REVIEW_PROSE,
  GUEST_READ_CHANNELS,
  authorizeGuestChannelTable,
  classifyShareOriginReachability,
  parsePublicShareOrigin,
  resolveShareOriginFromState,
  validateStrictGuestRelPath,
  extractPersonMentions,
  formatPersonMentionToken,
  parseGuestDisplayName,
  parseShareLabel,
  parseShareMaxUses,
  NATIVE_SHARE_MAX_TTL_MS,
  NATIVE_SHARE_TTL_CHOICES,
  redactGuestAttachmentPaths,
  splitGuestPromptPrefix,
  projectStateForGuest,
  sanitizeGuestRpcCommand,
  toGuestView,
  type ChannelTableShape,
  type GuestSessionResolver,
  type NativeShareGuestAuth,
} from "./native-share";
import type { BackendState, ProjectRecord, SessionSummary } from "./types";

const GUEST: NativeShareGuestAuth = {
  kind: "guest",
  guestId: "g-1",
  shareId: "s-1",
  tabId: "tab-shared",
  role: "viewer",
  displayName: "Alex",
  hostLabel: "workstation",
  credentialDigest: "deadbeef",
};

const ELIGIBLE: GuestSessionResolver = (tabId) =>
  tabId === "tab-shared"
    ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
    : null;

function fakeTable() {
  const calls: string[] = [];
  const table: ChannelTableShape = {
    request: {
      "state:get": () => { calls.push("state:get"); return { ok: true }; },
      "plan:read": (tabId: unknown) => { calls.push(`plan:read:${String(tabId)}`); return "plan"; },
      "session:spawn": () => { calls.push("session:spawn"); return "spawned"; },
      "project:add": () => { calls.push("project:add"); return "added"; },
      "settings:setNativeSharingEnabled": () => { calls.push("settings:setNativeSharingEnabled"); },
    },
    notify: {
      "rpc:send": (tabId: unknown, cmd: unknown) => { calls.push(`rpc:send:${String(tabId)}:${JSON.stringify(cmd)}`); },
      "tab:viewed": (clientId: unknown, tabId: unknown) => { calls.push(`tab:viewed:${String(clientId)}:${String(tabId)}`); },
      "browser-pane:subscribe": (tabId: unknown) => { calls.push(`browser-pane:subscribe:${String(tabId)}`); },
      "device-pane:subscribe": (tabId: unknown) => { calls.push(`device-pane:subscribe:${String(tabId)}`); },
      "pty:write": () => { calls.push("pty:write"); },
      "shell:write": () => { calls.push("shell:write"); },
    },
  };
  return { table, calls };
}

describe("channel allowlists", () => {
  it("contains only real channels declared in CH", () => {
    const known = new Set<string>(Object.values(CH));
    for (const ch of GUEST_READ_CHANNELS) expect(known.has(ch)).toBe(true);
    for (const ch of GUEST_CONTROL_NOTIFIES) expect(known.has(ch)).toBe(true);
    for (const ch of GUEST_ALLOWED_EVENTS) expect(known.has(ch)).toBe(true);
  });
});

describe("parseGuestDisplayName", () => {
  it("accepts trimmed non-empty display names up to 48 chars", () => {
    expect(parseGuestDisplayName("  Alex  ")).toBe("Alex");
    expect(parseGuestDisplayName("a".repeat(48))).toBe("a".repeat(48));
  });

  it("rejects empty, overly long, non-string, and control characters", () => {
    expect(parseGuestDisplayName("")).toBeNull();
    expect(parseGuestDisplayName("   ")).toBeNull();
    expect(parseGuestDisplayName("a".repeat(49))).toBeNull();
    expect(parseGuestDisplayName("Alex\nBob")).toBeNull();
    expect(parseGuestDisplayName("Alex\u0000")).toBeNull();
    expect(parseGuestDisplayName(123)).toBeNull();
  });
});

describe("splitGuestPromptPrefix", () => {
  it("peels canonical [From <displayName>]\\n prefixes including brackets and multi-line bodies", () => {
    expect(splitGuestPromptPrefix("[From Test]\nCan you tell me a story?")).toEqual({
      sender: "Test",
      principalKind: "guest",
      text: "Can you tell me a story?",
    });
    expect(splitGuestPromptPrefix("[From Alex [dev]]\nLine 1\nLine 2")).toEqual({
      sender: "Alex [dev]",
      principalKind: "guest",
      text: "Line 1\nLine 2",
    });
  });

  it("leaves plain prompts and malformed prefixes untouched", () => {
    for (const raw of [
      "Can you tell me a story?",
      "[From Test]",
      "[From Test]\n   ",
      "[From  Test ]\nHi",
      `[From ${"a".repeat(49)}]\nHi`,
      "[From ]\nHi",
    ]) {
      expect(splitGuestPromptPrefix(raw)).toEqual({ sender: null, text: raw });
    }
  });
});

describe("sanitizeGuestRpcCommand", () => {
  it("retains only a validated review selector through both passes, without early attribution", () => {
    const selection = {
      epoch: "01234567-89ab-4cde-8123-456789abcdef",
      messageIds: ["11234567-89ab-4cde-8123-456789abcdef"],
      previewHash: "a".repeat(64),
    };
    const frame = {
      type: "prompt", id: "req", message: REVIEW_PROSE, streamingBehavior: "followUp", reviewSelection: selection,
    };
    const sanitize = (cmd: unknown) => sanitizeGuestRpcCommand(cmd, "participant", "Alex", "member");
    expect(sanitize(sanitize(frame))).toEqual(frame);
    expect(sanitizeGuestRpcCommand(frame, "viewer")).toBeNull();
    for (const patch of [
      { type: "abort_and_prompt" }, { type: "get_messages" }, { message: "replacement" }, { streamingBehavior: "steer" },
      { images: [] }, { guestAttachmentIds: ["gst_upl_abcdefgh"] }, { reviewGuard: {} }, { reviewSelection: null },
      ...[
        { messageIds: [] }, { messageIds: [...selection.messageIds, ...selection.messageIds] },
        { messageIds: ["bad"] }, { previewHash: "A".repeat(64) }, { author: "Host" },
      ].map(change => ({ reviewSelection: { ...selection, ...change } })),
    ]) {
      expect(sanitize({ ...frame, ...patch })).toBeNull();
    }
  });

  it("allows read-only RPC query commands for viewers and strips unexpected fields", () => {
    expect(
      sanitizeGuestRpcCommand({ type: "get_state", id: "req-1", extra: "drop-me" }, "viewer"),
    ).toEqual({ type: "get_state", id: "req-1" });
    expect(sanitizeGuestRpcCommand({ type: "get_messages" }, "viewer")).toEqual({ type: "get_messages" });
    expect(sanitizeGuestRpcCommand({ type: "prompt", message: "hi" }, "viewer")).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "abort" }, "viewer")).toBeNull();
  });

  it("allows and prefixes participant prompt, follow_up, steer, and abort_and_prompt while stripping extras", () => {
    expect(
      sanitizeGuestRpcCommand(
        { type: "prompt", id: "p1", message: "hello", streamingBehavior: "steer", images: ["bad"], foo: 1 },
        "participant",
        "Alex",
      ),
    ).toEqual({
      type: "prompt",
      id: "p1",
      message: "[From Alex]\nhello",
      streamingBehavior: "steer",
    });
    expect(
      sanitizeGuestRpcCommand({ type: "abort_and_prompt", message: "stop and do X" }, "participant", "Alex"),
    ).toEqual({
      type: "abort_and_prompt",
      message: "[From Alex]\nstop and do X",
    });
    expect(sanitizeGuestRpcCommand({ type: "abort_and_restore_queue", extra: true }, "participant")).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "get_subagent_messages", id: "2", subagentId: "sub-1" }, "viewer")).toEqual({
      type: "get_subagent_messages",
      id: "2",
      subagentId: "sub-1",
    });
    expect(sanitizeGuestRpcCommand({ type: "remove_queued_message", id: "3", message: "hi", queue: "followUp" }, "participant", "Alex")).toEqual({
      type: "remove_queued_message",
      id: "3",
      message: "hi",
      queue: "followUp",
    });
    expect(sanitizeGuestRpcCommand({ type: "promote_queued_message", id: "4", message: "hi" }, "participant", "Alex")).toEqual({
      type: "promote_queued_message",
      id: "4",
      message: "hi",
    });
    expect(
      sanitizeGuestRpcCommand(
        { type: "prompt", message: "", guestAttachmentIds: ["gst_upl_12345678"] },
        "participant",
        "Alex",
      ),
    ).toEqual({
      type: "prompt",
      message: "[From Alex]\n",
      guestAttachmentIds: ["gst_upl_12345678"],
    });
  });

  it("rejects malformed, empty, oversized, or owner-only RPC commands", () => {
    expect(sanitizeGuestRpcCommand({ type: "prompt", message: 123 }, "participant", "Alex")).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "prompt", message: "   " }, "participant", "Alex")).toBeNull();
    expect(
      sanitizeGuestRpcCommand({ type: "prompt", message: "a".repeat(GUEST_MAX_MESSAGE_CHARS + 1) }, "participant", "Alex"),
    ).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "extension_ui_response", id: "1", value: "approve" }, "participant")).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "set_model", provider: "a", modelId: "b" }, "participant")).toBeNull();
    expect(sanitizeGuestRpcCommand({ type: "bash", command: "id" }, "participant")).toBeNull();
  });

  it("rejects internal /omp-ui-* bridge slash commands across all prompt-bearing types", () => {
    for (const type of ["prompt", "follow_up", "steer", "abort_and_prompt"] as const) {
      expect(sanitizeGuestRpcCommand({ type, message: "/omp-ui-step-summaries" }, "participant", "Alex")).toBeNull();
      expect(sanitizeGuestRpcCommand({ type, message: "  /omp-ui-limits" }, "participant", "Alex")).toBeNull();
      expect(
        sanitizeGuestRpcCommand(
          { type, message: '/omp-ui-composer-predictions request {"requestId":"1"}' },
          "participant",
          "Alex",
        ),
      ).toBeNull();
      expect(sanitizeGuestRpcCommand({ type, message: "/OMP-UI-STEP-SUMMARIES" }, "participant", "Alex")).toBeNull();
    }
    // Ordinary chat mentioning a bridge command mid-sentence is still allowed and prefixed.
    expect(
      sanitizeGuestRpcCommand({ type: "prompt", message: "what is /omp-ui-step-summaries?" }, "participant", "Alex"),
    ).toEqual({
      type: "prompt",
      message: "[From Alex]\nwhat is /omp-ui-step-summaries?",
    });
  });
});

describe("authorizeGuestChannelTable", () => {
  it("keeps review owner bindings private and gates edits on current participation", () => {
    const { table, calls } = fakeTable();
    const channels = [CH.nativeShareGetReview, CH.nativeShareEditReview, CH.resolveReviewSources];
    const base = {
      ...table,
      request: Object.fromEntries(channels.map(channel => [channel, () => calls.push(channel)])),
    };
    let auth = GUEST;
    const gated = authorizeGuestChannelTable(base, () => auth, ELIGIBLE);
    const invoke = (channel: string, tab = "tab-shared") =>
      (gated.request[channel] as (tabId: string) => unknown)(tab);
    invoke(CH.nativeShareGetReview);
    expect(() => invoke(CH.nativeShareGetReview, "other-tab")).toThrow("Forbidden");
    expect(() => invoke(CH.nativeShareEditReview)).toThrow("Forbidden");
    auth = { ...GUEST, role: "participant" };
    invoke(CH.nativeShareEditReview);
    expect(() => invoke(CH.resolveReviewSources)).toThrow("Forbidden");
    expect(calls).toEqual([CH.nativeShareGetReview, CH.nativeShareEditReview]);
  });

  it("passes non-guest tables through untouched", () => {
    const { table } = fakeTable();
    expect(authorizeGuestChannelTable(table, () => null, ELIGIBLE)).toBe(table);
  });

  it("default-denies non-allowlisted requests and cross-tab reads", () => {
    const { table, calls } = fakeTable();
    const gated = authorizeGuestChannelTable(table, () => GUEST, ELIGIBLE);

    expect(() => (gated.request["session:spawn"] as () => unknown)()).toThrow("Forbidden");
    expect(() => (gated.request["project:add"] as () => unknown)()).toThrow("Forbidden");
    expect(() => (gated.request["plan:read"] as (t: string) => unknown)("other-tab")).toThrow("Forbidden");
    expect((gated.request["plan:read"] as (t: string) => unknown)("tab-shared")).toBe("plan");
    expect((gated.request["state:get"] as () => unknown)()).toEqual({ ok: true });
    expect(calls).toEqual(["plan:read:tab-shared", "state:get"]);
  });

  it("re-checks isGuestActive and session eligibility on every call", () => {
    let active = true;
    const { table, calls } = fakeTable();
    const gated = authorizeGuestChannelTable(table, () => GUEST, ELIGIBLE, () => active);

    expect((gated.request["state:get"] as () => unknown)()).toEqual({ ok: true });
    active = false;
    expect(() => (gated.request["state:get"] as () => unknown)()).toThrow("Forbidden");
    expect(() => (gated.request["plan:read"] as (t: string) => unknown)("tab-shared")).toThrow("Forbidden");
    (gated.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-shared", { type: "get_state" });
    (gated.notify["browser-pane:subscribe"] as (t: string) => void)("tab-shared");
    expect(calls).toEqual(["state:get"]);
  });

  it("gates notify channels strictly by role, command allowlist, and bound tab", () => {
    const viewer = fakeTable();
    const viewerGate = authorizeGuestChannelTable(viewer.table, () => GUEST, ELIGIBLE);
    (viewerGate.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-shared", { type: "get_messages", id: "1" });
    (viewerGate.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-shared", { type: "prompt", message: "nope" });
    (viewerGate.notify["rpc:send"] as (t: string, c: unknown) => void)("other-tab", { type: "get_messages" });
    (viewerGate.notify["pty:write"] as () => void)();
    (viewerGate.notify["shell:write"] as () => void)();
    (viewerGate.notify["device-pane:subscribe"] as (t: string) => void)("tab-shared");
    (viewerGate.notify["browser-pane:subscribe"] as (t: string) => void)("tab-shared");
    (viewerGate.notify["browser-pane:subscribe"] as (t: string) => void)("other-tab");
    (viewerGate.notify["tab:viewed"] as (c: string, t: string) => void)("c1", "tab-shared");
    (viewerGate.notify["tab:viewed"] as (c: string, t: string) => void)("c1", "other-tab");
    expect(viewer.calls).toEqual([
      'rpc:send:tab-shared:{"type":"get_messages","id":"1"}',
      "browser-pane:subscribe:tab-shared",
      "tab:viewed:c1:tab-shared",
    ]);

    const part = fakeTable();
    const participantGate = authorizeGuestChannelTable(
      part.table,
      () => ({ ...GUEST, role: "participant" }),
      ELIGIBLE,
    );
    (participantGate.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-shared", {
      type: "prompt",
      message: "hi",
      images: ["stripped"],
    });
    (participantGate.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-shared", {
      type: "extension_ui_response",
      value: "approve",
    });
    expect(part.calls).toEqual([
      'rpc:send:tab-shared:{"type":"prompt","message":"[From Alex]\\nhi"}',
    ]);
  });

  it("denies reads when session becomes private or dormant", () => {
    const { table } = fakeTable();
    const gated = authorizeGuestChannelTable(
      table,
      () => GUEST,
      () => ({ live: true, owned: true, local: true, private: true, chat: false, mode: "rpc" }),
      () => false,
    );
    expect(() => (gated.request["state:get"] as () => unknown)()).toThrow("Forbidden");
    expect(() => (gated.request["plan:read"] as (t: string) => unknown)("tab-shared")).toThrow("Forbidden");
  });

  it("allows state:get while hibernated but denies live read/write channels", () => {
    const { table } = fakeTable();
    const gated = authorizeGuestChannelTable(
      table,
      () => GUEST,
      () => ({ live: false, owned: true, local: true, private: false, chat: false, mode: "rpc" }),
      () => true,
    );
    expect((gated.request["state:get"] as () => unknown)()).toEqual({ ok: true });
    expect(() => (gated.request["plan:read"] as (t: string) => unknown)("tab-shared")).toThrow("Forbidden");
  });

  it("authorizes project-scoped guests across eligible tabs in the same project and blocks unpinned writes", () => {
    const { table, calls } = fakeTable();
    const projectGuest: NativeShareGuestAuth = {
      ...GUEST,
      scopeKind: "project",
      tabId: "",
      projectName: "Alpha",
      projectKey: "local\0/proj/alpha",
      role: "participant",
    };
    const gated = authorizeGuestChannelTable(
      table,
      () => projectGuest,
      (tabId) => {
        if (tabId === "tab-a") {
          return { live: true, owned: true, local: true, projectKey: "local\0/proj/alpha", needsWriteApprovalPin: false, private: false, chat: false, mode: "rpc" };
        }
        if (tabId === "tab-yolo") {
          return { live: true, owned: true, local: true, projectKey: "local\0/proj/alpha", needsWriteApprovalPin: true, private: false, chat: false, mode: "rpc" };
        }
        if (tabId === "tab-other") {
          return { live: true, owned: true, local: true, projectKey: "local\0/proj/beta", needsWriteApprovalPin: false, private: false, chat: false, mode: "rpc" };
        }
        return null;
      },
      () => true,
    );
    expect((gated.request["plan:read"] as (t: string) => unknown)("tab-a")).toBe("plan");
    expect((gated.request["plan:read"] as (t: string) => unknown)("tab-yolo")).toBe("plan");
    expect(() => (gated.request["plan:read"] as (t: string) => unknown)("tab-other")).toThrow("Forbidden");
    // Unpinned yolo tab rejects participant rpc:send mutating commands but allows read commands
    (gated.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-yolo", { type: "prompt", message: "hi" });
    (gated.notify["rpc:send"] as (t: string, c: unknown) => void)("tab-yolo", { type: "get_state" });
    expect(calls).toEqual([
      "plan:read:tab-a",
      "plan:read:tab-yolo",
      'rpc:send:tab-yolo:{"type":"get_state"}',
    ]);
  });
});

describe("projectStateForGuest", () => {
  it("projects only the shared tab and strips all host secrets, paths, hooks, and other sessions", () => {
    const project: ProjectRecord = {
      path: "/home/alice/secret-repo",
      name: "secret-repo",
      addedAt: "2026-01-01T00:00:00Z",
      lastModel: "anthropic/claude",
      lastThinkingLevel: "high",
      lastAdvisor: true,
      lastAdvisorModel: "openai/gpt",
      defaultModel: "anthropic/claude",
      defaultAdvisorModel: "openai/gpt",
      browserClock: true,
      councilRoster: { version: 1, members: [] } as unknown as ProjectRecord["councilRoster"],
      knowledgeHome: { vault: "PrivateVault", folder: "Notes" } as unknown as ProjectRecord["knowledgeHome"],
      repositoryKey: "github.com/alice/secret-repo",
      icon: null,
      worktreeSetup: { copyPaths: [".env"], copyMode: "copy", postCreateCommand: "TOKEN=xyz ./setup.sh" },
      mcpOverrides: { secretMcp: true },
      hostToolOverrides: { renderUi: true },
    };
    const sharedSession = {
      tabId: "tab-shared",
      sessionId: "01900000-real-uuid",
      lineageDir: "omp-ui--secret--uuid",
      projectCwd: "/home/alice/secret-repo",
      worktree: { path: "/home/alice/.config/worktrees/wt1", branch: "feat/x", base: "main" },
      planImplementationSource: { sourceTabId: "tab-other", sourcePlanKey: "k" },
      experiment: { id: "exp-1" },
      launchedAt: "2026-01-01T00:00:00Z",
      mode: "rpc-ui",
      agentMode: "build",
      compactionMethod: null,
      approvalMode: "write",
      serviceTier: null,
      model: "anthropic/claude",
      thinkingLevel: "medium",
      advisor: false,
      advisorModel: null,
      subagentModels: null,
      proposedPlans: [{ key: "local://a.md", title: "Plan", status: "pending" }],
      private: false,
      chat: false,
      askSource: { tabId: "tab-other" },
      fleet: { dispatchId: "d1" },
      autoTitled: false,
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
      pinnedAtMs: 123,
      settledAtMs: null,
      heldPrompt: { text: "secret held" },
      scheduledPrompt: { text: "secret sched" },
      routine: { id: "r1" },
      swarm: { id: "sw1" },
      planReview: { partnerTabId: "tab-partner" },
      ephemeralWorkspace: { path: "/tmp/eph" },
      pullRequests: [{ number: 1, url: "https://example.com", state: "open", checks: null }],
      autoSettleOnMerge: null,
      capabilityOverrides: { mcpServers: { privateMcp: true }, skills: {} },
      cachedTitle: "Shared Title",
      cachedModified: "2026-01-01T00:00:00Z",
      title: "Shared Title",
      status: "running",
      live: "live",
      pendingPlan: { title: "P", planFilePath: "local://p.md", planAbsPath: "/home/alice/p.md", frameId: "f1", proposedAt: "2026-01-01" },
      planSettle: null,
      streamStalled: false,
      pendingDialogs: [{ type: "extension_ui_request", id: "dlg-1" }],
      secretRequest: { promptId: "p1", name: "PROD_KEY" },
      heldSecrets: [{ name: "PROD_KEY" }],
      projectRequest: { promptId: "pr1", url: "https://private.git" },
      cloneProgress: "Cloning https://private.git...",
      modelHold: { reason: "unreachable", model: "m", provider: "local", endpoint: "10.0.0.5:8000" },
      forkSourceTabId: "tab-parent",
      spend: { totalUsd: 42 },
    } as unknown as SessionSummary;

    const fullState = {
      nativeSharingEnabled: true,
      projects: [
        {
          project,
          sessions: [sharedSession, { ...sharedSession, tabId: "tab-other", title: "Private" }],
        },
      ],
      chats: [{ ...sharedSession, tabId: "tab-chat", chat: true }],
      ephemeralSessions: [],
      remoteInstances: [{ instanceId: "i1" }],
      fleetPeers: [{ peerId: "p1" }],
      swarms: [{ id: "sw1" }],
      planReviews: [{ id: "pr1" }],
    } as unknown as BackendState;

    const result = projectStateForGuest(fullState, GUEST);
    expect(result.guestSession).toEqual(toGuestView(GUEST));
    expect("credentialDigest" in (result.guestSession as unknown as Record<string, unknown>)).toBe(false);
    expect(result.nativeSharingEnabled).toBe(false);
    expect(result.htmlArtifactScripts).toBe(false);
    expect(result.artifactLibraryEnabled).toBe(false);
    expect(result.storedThemes).toEqual([]);
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0]!.project.path).toBe("");
    expect(result.projects[0]!.project.name).toBe("secret-repo");
    expect(result.projects[0]!.project.worktreeSetup).toBeNull();
    expect(result.projects[0]!.project.knowledgeHome).toBeNull();
    expect(result.projects[0]!.project.councilRoster).toBeNull();
    expect(result.projects[0]!.project.repositoryKey).toBeNull();
    expect(result.projects[0]!.project.mcpOverrides).toBeNull();
    expect(result.projects[0]!.project.hostToolOverrides).toBeNull();

    expect(result.projects[0]!.sessions).toHaveLength(1);
    const s = result.projects[0]!.sessions[0]!;
    expect(s.tabId).toBe("tab-shared");
    expect(s.sessionId).toBe("shared");
    expect(s.lineageDir).toBe("");
    expect(s.projectCwd).toBe("");
    expect(s.worktree).toEqual({ path: "", branch: "feat/x", base: null });
    expect(s.secretRequest).toBeNull();
    expect(s.heldSecrets).toBeUndefined();
    expect(s.projectRequest).toBeNull();
    expect(s.cloneProgress).toBeNull();
    expect(s.pendingDialogs).toEqual([]);
    expect(s.pendingPlan).toBeNull();
    expect(s.modelHold).toBeNull();
    expect(s.spend).toBeNull();
    expect(s.fleet).toBeNull();
    expect(s.swarm).toBeNull();
    expect(s.planReview).toBeNull();
    expect(s.ephemeralWorkspace).toBeNull();
    expect(s.askSource).toBeNull();
    expect(s.capabilityOverrides).toBeNull();
    expect(s.forkSourceTabId).toBeNull();
    expect(result.chats).toEqual([]);
    expect(result.remoteInstances).toEqual([]);
    expect(result.fleetPeers).toEqual([]);
    expect(result.swarms).toEqual([]);
    expect(result.planReviews).toEqual([]);
    void vi;
  });

  it("validates share labels, maxUses, 30d TTL, and nullable shareId on guest views", () => {
    expect(NATIVE_SHARE_MAX_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(NATIVE_SHARE_TTL_CHOICES.map((c) => c.label)).toEqual(["1h", "4h", "24h", "7d", "30d"]);

    expect(parseShareLabel(undefined)).toBe("");
    expect(parseShareLabel(null)).toBe("");
    expect(parseShareLabel("  Design review  ")).toBe("Design review");
    expect(parseShareLabel("a".repeat(65))).toBeNull();
    expect(parseShareLabel("bad\nlabel")).toBeNull();
    expect(parseShareLabel(123)).toBeNull();

    expect(parseShareMaxUses(undefined)).toBeNull();
    expect(parseShareMaxUses(null)).toBeNull();
    expect(parseShareMaxUses(1)).toBe(1);
    expect(parseShareMaxUses(1000)).toBe(1000);
    expect(parseShareMaxUses(0)).toBe("invalid");
    expect(parseShareMaxUses(1001)).toBe("invalid");
    expect(parseShareMaxUses(1.5)).toBe("invalid");
    expect(parseShareMaxUses("5")).toBe("invalid");

    const detached = toGuestView({ ...GUEST, shareId: null });
    expect(detached.shareId).toBeNull();
  });

  it("extracts @person mentions with quoting, case-insensitivity, and code/email exclusions", () => {
    expect(formatPersonMentionToken("Alex")).toBe("@Alex");
    expect(formatPersonMentionToken("Alex Rivera")).toBe('@"Alex Rivera"');

    const known = ["Alex", "Alex Rivera", "omp", "workstation"];
    const text =
      'Hey @alex, ask @"alex rivera" and @omp! Ignore alice@alex.com, `@alex`, and ```\n@omp\n```.';
    const hits = extractPersonMentions(text, known);
    expect(hits.map((h) => h.name)).toEqual(["Alex", "Alex Rivera", "omp"]);
    expect(hits.map((h) => text.slice(h.from, h.to))).toEqual([
      "@alex",
      '@"alex rivera"',
      "@omp",
    ]);

    // Unicode case-fold expansion (İ U+0130 -> i + combining dot) must not shift indices.
    const unicodeText = "İ @Alex";
    const unicodeHits = extractPersonMentions(unicodeText, ["Alex"]);
    expect(unicodeHits).toEqual([{ from: 2, to: 7, name: "Alex" }]);
  });

  it("redacts <attached documents> name: path lines to upload:// handles", () => {
    const raw = [
      "Please check these",
      "<attached documents>",
      "notes.txt: /tmp/omp-ui-share-uploads-abc/t1/gst_upl_1234567890abcdef.txt",
      "spec.pdf: /home/austin/.config/@omp-ui/desktop/docs/uuid-spec.pdf",
      "</attached documents>",
    ].join("\n");
    const redacted = redactGuestAttachmentPaths(raw);
    expect(redacted).toContain("notes.txt: upload://gst_upl_1234567890abcdef");
    expect(redacted).toContain("spec.pdf: upload://uuid-spec.pdf");
    expect(redacted).not.toContain("/tmp/");
    expect(redacted).not.toContain("/home/austin");

    const unterminated = [
      "Streamed frame",
      "<attached documents>",
      "notes.txt: /tmp/omp-ui-share-uploads-abc/t1/gst_upl_1234567890abcdef.txt",
    ].join("\n");
    const redactedUnterminated = redactGuestAttachmentPaths(unterminated);
    expect(redactedUnterminated).toContain("notes.txt: upload://gst_upl_1234567890abcdef");
    expect(redactedUnterminated).not.toContain("/tmp/");

    const withColon = [
      "<attached documents>",
      "TODO: notes.md: /tmp/omp-ui-share-uploads-abc/t1/gst_upl_1234567890abcdef.md",
      "</attached documents>",
    ].join("\n");
    expect(redactGuestAttachmentPaths(withColon)).toContain(
      "TODO: notes.md: upload://gst_upl_1234567890abcdef",
    );
  });
});

describe("M3 origin parsing, reachability, and strict rel paths", () => {
  it("parses and normalizes Public share URLs", () => {
    expect(parsePublicShareOrigin("")).toBeNull();
    expect(parsePublicShareOrigin("   ")).toBeNull();
    expect(parsePublicShareOrigin(null)).toBeNull();
    expect(parsePublicShareOrigin("https://OMP.Example.com:443/")).toBe("https://omp.example.com");
    expect(parsePublicShareOrigin("http://example.com:80")).toBe("http://example.com");
    expect(parsePublicShareOrigin("https://omp.example.com:8443")).toBe("https://omp.example.com:8443");
    expect(parsePublicShareOrigin("https://omp.example.com/subpath")).toBe("invalid");
    expect(parsePublicShareOrigin("https://omp.example.com?a=1")).toBe("invalid");
    expect(parsePublicShareOrigin("https://omp.example.com#frag")).toBe("invalid");
    expect(parsePublicShareOrigin("https://user:pass@omp.example.com")).toBe("invalid");
    expect(parsePublicShareOrigin("ftp://omp.example.com")).toBe("invalid");
  });

  it("classifies origin reachability accurately", () => {
    expect(classifyShareOriginReachability("http://localhost:4677")).toBe("loopback");
    expect(classifyShareOriginReachability("http://127.0.0.1:4677")).toBe("loopback");
    expect(classifyShareOriginReachability("http://[::1]:4677")).toBe("loopback");
    expect(classifyShareOriginReachability("http://192.168.1.42:4677")).toBe("lan");
    expect(classifyShareOriginReachability("http://10.0.0.5:4677")).toBe("lan");
    expect(classifyShareOriginReachability("http://100.64.0.1:4677")).toBe("lan");
    expect(classifyShareOriginReachability("https://devbox.local:4677")).toBe("lan");
    expect(classifyShareOriginReachability("http://omp.example.com")).toBe("public-http");
    expect(classifyShareOriginReachability("https://devbox.tailnet.ts.net")).toBe("public-https");
  });

  it("prefers configured publicOrigin in resolveShareOriginFromState", () => {
    expect(
      resolveShareOriginFromState({
        status: "listening",
        urls: ["http://127.0.0.1:4677", "http://192.168.1.5:4677"],
        publicOrigin: "https://share.example.com",
      }),
    ).toBe("https://share.example.com");
    expect(
      resolveShareOriginFromState({
        status: "listening",
        urls: ["http://127.0.0.1:4677", "http://192.168.1.5:4677"],
        publicOrigin: null,
      }),
    ).toBe("http://192.168.1.5:4677");
    expect(
      resolveShareOriginFromState({
        status: "stopped",
        urls: ["https://share.example.com"],
        publicOrigin: "https://share.example.com",
      }),
    ).toBeNull();
  });

  it("rejects traversal, absolute, and NUL paths in validateStrictGuestRelPath", () => {
    expect(validateStrictGuestRelPath("src/index.ts")).toBe("src/index.ts");
    expect(() => validateStrictGuestRelPath("")).toThrow();
    expect(() => validateStrictGuestRelPath("/etc/passwd")).toThrow();
    expect(() => validateStrictGuestRelPath("../secret")).toThrow();
    expect(() => validateStrictGuestRelPath("src/../../secret")).toThrow();
    expect(() => validateStrictGuestRelPath("C:\\Windows\\win.ini")).toThrow();
    expect(() => validateStrictGuestRelPath("a\0b")).toThrow();
  });

  it("gates native-share:startSession and native-share:resumeSession by exact capability (#1932)", () => {
    const pKey = "local\0/repo/alpha";
    const startSpy = vi.fn<(handle: string) => { ok: true; tabId: string }>(() => ({
      ok: true as const,
      tabId: "new-tab",
    }));
    const resumeSpy = vi.fn<(tabId: string) => { ok: true; tabId: string }>(() => ({
      ok: true as const,
      tabId: "dormant-tab",
    }));
    const baseTable = {
      request: {
        "native-share:startSession": startSpy,
        "native-share:resumeSession": resumeSpy,
      },
      notify: {},
    };
    const resolver = (tabId: string) =>
      tabId === "dormant-tab"
        ? { live: false, owned: true, local: true, projectKey: pKey, private: false, chat: false, mode: "rpc" }
        : null;

    // Legacy participant project link (allowStartSession/allowResumeSession omitted) -> Forbidden for both.
    const legacyGuest: NativeShareGuestAuth = {
      kind: "guest",
      guestId: "g1",
      shareId: "s1",
      scopeKind: "project",
      tabId: "",
      projectKey: pKey,
      projectHandle: "proj_abc",
      role: "participant",
      displayName: "Alex",
      hostLabel: "Host",
      credentialDigest: "d",
    };
    const legacyTable = authorizeGuestChannelTable(baseTable, () => legacyGuest, resolver);
    expect(() => legacyTable.request["native-share:startSession"]!("proj_abc")).toThrow("Forbidden");
    expect(() => legacyTable.request["native-share:resumeSession"]!("dormant-tab")).toThrow("Forbidden");

    // Opt-in project link with start + resume allowed -> permitted; launchPolicy stripped by toGuestView.
    const optInGuest: NativeShareGuestAuth = {
      ...legacyGuest,
      allowStartSession: true,
      allowResumeSession: true,
      launchPolicy: { model: "anthropic/claude-sonnet-4", workspace: "worktree", maxCostUsd: 5, maxConcurrentSessions: 2 },
    };
    const optInTable = authorizeGuestChannelTable(baseTable, () => optInGuest, resolver);
    expect(optInTable.request["native-share:startSession"]!("proj_abc")).toEqual({ ok: true, tabId: "new-tab" });
    expect(optInTable.request["native-share:resumeSession"]!("dormant-tab")).toEqual({ ok: true, tabId: "dormant-tab" });
    expect("launchPolicy" in toGuestView(optInGuest)).toBe(false);
  });

  it("enforces shared-artifact fail-closed grants, edit_shared_content ceiling, and owner-only library channels", () => {
    const shareArtifactId = "art_" + "1".repeat(32);
    const otherArtifactId = "art_" + "2".repeat(32);
    const viewGrant = {
      shareArtifactId,
      tabId: "tab-1",
      title: "Sprint Board",
      format: "openui" as const,
      managed: true,
      interactiveSupported: true,
      access: "view" as const,
      revisionNumber: 1,
      stateRevision: 0,
      revisionStatus: "current" as const,
    };
    const interactGrant = { ...viewGrant, access: "interact" as const };
    const htmlGrant = {
      ...viewGrant,
      format: "html" as const,
      interactiveSupported: false,
      access: "interact" as const,
    };
    const resolver = (tabId: string) =>
      tabId === "tab-1"
        ? {
            live: true,
            owned: true,
            local: true,
            needsWriteApprovalPin: true,
            private: false,
            chat: false,
            mode: "rpc",
          }
        : null;
    const participant: NativeShareGuestAuth = {
      kind: "guest",
      guestId: "g-1",
      shareId: "s-1",
      tabId: "tab-1",
      role: "participant",
      displayName: "Alex",
      hostLabel: "Host",
      credentialDigest: "d",
    };
    const viewer: NativeShareGuestAuth = { ...participant, role: "viewer" };
    const memberEditOnly: NativeShareGuestAuth = {
      ...participant,
      scopeKind: "member",
      principalKind: "member",
      personId: "p-1",
      memberScope: {
        projects: {},
        sessionOverrides: {
          "tab-1": { capabilities: ["view", "edit_shared_content"], restricted: false },
        },
      },
    };
    const memberViewOnly: NativeShareGuestAuth = {
      ...participant,
      scopeKind: "member",
      principalKind: "member",
      personId: "p-2",
      memberScope: {
        projects: {},
        sessionOverrides: {
          "tab-1": { capabilities: ["view"], restricted: false },
        },
      },
    };

    const ok = (...args: unknown[]) => {
      void args;
      return { ok: true };
    };
    const table = {
      request: {
        "shared-artifact:list": ok,
        "shared-artifact:open": ok,
        "shared-artifact:sync": ok,
        "shared-artifact:subscribe": ok,
        "shared-artifact:patchState": ok,
        "shared-artifact:previewPublish": ok,
        "shared-artifact:ownerEdit": ok,
        "shared-artifact:ownerGrants": ok,
        "artifacts:list": ok,
        "artifacts:read": ok,
        "artifacts:patchUserState": ok,
      },
      notify: {},
    };

    // Owner-only channels always Forbidden for guests
    const participantViewTable = authorizeGuestChannelTable(
      table,
      () => participant,
      resolver,
      undefined,
      undefined,
      () => [viewGrant],
    );
    expect(() => participantViewTable.request["artifacts:list"]!()).toThrow("Forbidden");
    expect(() => participantViewTable.request["artifacts:read"]!()).toThrow("Forbidden");
    expect(() => participantViewTable.request["artifacts:patchUserState"]!()).toThrow("Forbidden");
    expect(() => participantViewTable.request["shared-artifact:previewPublish"]!("tab-1", "uuid")).toThrow("Forbidden");
    expect(() => participantViewTable.request["shared-artifact:ownerEdit"]!({})).toThrow("Forbidden");
    expect(() => participantViewTable.request["shared-artifact:ownerGrants"]!("tab-1")).toThrow("Forbidden");

    // View grant permits read/open/sync/subscribe but rejects patchState and unknown handle
    expect(participantViewTable.request["shared-artifact:list"]!("tab-1")).toEqual({ ok: true });
    expect(participantViewTable.request["shared-artifact:open"]!("tab-1", shareArtifactId)).toEqual({ ok: true });
    expect(participantViewTable.request["shared-artifact:sync"]!("tab-1", shareArtifactId, {})).toEqual({ ok: true });
    expect(participantViewTable.request["shared-artifact:subscribe"]!("tab-1", shareArtifactId, true)).toEqual({ ok: true });
    expect(() => participantViewTable.request["shared-artifact:open"]!("tab-1", otherArtifactId)).toThrow("Forbidden");
    expect(() => participantViewTable.request["shared-artifact:patchState"]!("tab-1", shareArtifactId, {})).toThrow("Forbidden");
    // Unsubscribe cleanup is allowed on tab even for ungranted handle
    expect(participantViewTable.request["shared-artifact:subscribe"]!("tab-1", otherArtifactId, false)).toEqual({ ok: true });

    // Interact grant permits patchState even when needsWriteApprovalPin=true and without participate cap
    const memberEditTable = authorizeGuestChannelTable(
      table,
      () => memberEditOnly,
      resolver,
      undefined,
      undefined,
      () => [interactGrant],
    );
    expect(memberEditTable.request["shared-artifact:patchState"]!("tab-1", shareArtifactId, {})).toEqual({ ok: true });

    // Missing edit_shared_content capability blocks patchState even with interact grant
    const memberViewTable = authorizeGuestChannelTable(
      table,
      () => memberViewOnly,
      resolver,
      undefined,
      undefined,
      () => [interactGrant],
    );
    expect(() => memberViewTable.request["shared-artifact:patchState"]!("tab-1", shareArtifactId, {})).toThrow("Forbidden");

    // Viewer guest role lacks edit_shared_content -> blocks patchState
    const viewerTable = authorizeGuestChannelTable(
      table,
      () => viewer,
      resolver,
      undefined,
      undefined,
      () => [interactGrant],
    );
    expect(() => viewerTable.request["shared-artifact:patchState"]!("tab-1", shareArtifactId, {})).toThrow("Forbidden");

    // HTML / non-interactive artifact blocks patchState even with interact grant
    const htmlTable = authorizeGuestChannelTable(
      table,
      () => participant,
      resolver,
      undefined,
      undefined,
      () => [htmlGrant],
    );
    expect(() => htmlTable.request["shared-artifact:patchState"]!("tab-1", shareArtifactId, {})).toThrow("Forbidden");

    // projectStateForGuest includes caller's sharedArtifactGrants while keeping library & scripts off
    const projected = projectStateForGuest(
      { projects: [], remoteInstances: [] } as unknown as BackendState,
      participant,
      undefined,
      () => [interactGrant],
    );
    expect(projected.artifactLibraryEnabled).toBe(false);
    expect(projected.htmlArtifactScripts).toBe(false);
    expect(
      (projected as BackendState & { sharedArtifactGrants?: unknown[] }).sharedArtifactGrants,
    ).toEqual([interactGrant]);
  });
});

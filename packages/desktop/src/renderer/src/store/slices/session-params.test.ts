// Session parameter slice tests (moved verbatim from store.test.ts for #295).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXPERIMENT_PROPOSAL_SENTINEL, type ExperimentProposal } from "@omp-ui/core/autoresearch";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import { REVIEW_PROSE } from "@omp-ui/core/native-share";
import type { ArtifactReference, ArtifactRefreshEntry } from "@omp-ui/core/artifacts";
import type { SessionReference } from "@omp-ui/core/types";
import {
  ARTIFACT_REFRESH_HINT,
  SESSION_REFERENCE_HINT_V2,
  parseArtifactPromptReferences,
  splitArtifactRefreshContext,
  withArtifactRefreshContext,
  withArtifactReferenceContext,
} from "@omp-ui/core/artifact-references";
import { withAnnotationContext } from "@omp-ui/core/annotations";
import { setSttCaptureFactoryForTests, type SttCaptureEvents } from "../../lib/stt-capture";
import { withAttachmentRoutingContext } from "../../lib/attachment-routing";
import { withDocumentContext } from "../../lib/document-context";
import { splitSessionReferenceContext, withSessionReferenceContext } from "../../lib/session-references";
import {
  LIVE_CONNECT_TIMEOUT_MS,
  LIVE_TALK_RELEASE_TAIL_MS,
  type LiveSnapshot,
} from "@omp-ui/core/live-voice";
import { emptySessionRuntime } from "../../lib/rpc-types";
import { backendState, remoteOwnedState, rpcTabState, tabInfo } from "../../test/fixtures";
import { historyToItems, type RenderItem } from "../../lib/transcript";
import { h } from "../../test/store-harness";
import { backend } from "../../backend";
import { createMachinery, peekTabRuntime, resetTabRuntimesForTests, stopOwnedLiveCallsForUnload } from "./shared";
import { installLiveVoiceParkResumeGuard } from "./view";
import { setLivePeerFactoryForTests } from "../../lib/live-peer";
import { preloadHtmlPlanReviewText } from "./session-params";

const ONE_IMAGE_CONTEXT =
  "[omp-ui attachment routing: For tool calls, this prompt's attached image is available as attachment://1. Attachment handles restart at 1 for each prompt.]";
const TWO_IMAGE_CONTEXT =
  "[omp-ui attachment routing: For tool calls, this prompt's attached images are available as attachment://1, attachment://2. Attachment handles restart at 1 for each prompt.]";
describe("prompting, slash commands, and session ops", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
    h.sent.length = 0;
  });

  /** Answers every outstanding command with `data`, so a method promise settles. */
  const settleAll = async (data: unknown = {}): Promise<void> => {
    for (let wave = 0; wave < 3; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, data);
    }
  };

  it.each(["host", "participant"])("admits one isolated %s review selector, never the fallback on an older backend", async actor => {
    const original = Object.getOwnPropertyDescriptor(backend, "nativeShareGetReview");
    const previous = h.useStore.getState();
    const state = h.stateWithRecord("sess-1");
    state.nativeSharingEnabled = true;
    state.projects[0]!.sessions[0]!.approvalMode = "write";
    if (actor === "participant") state.guestSession = {
      guestId: "g-1", shareId: "link", tabId: h.TAB, role: "participant", displayName: "Alex", hostLabel: "Host",
    };
    const selection = {
      epoch: "784be92c-4761-40f1-8e14-acf2be7a6d3e",
      messageIds: ["31681d1d-a289-4376-b60f-ffedac6ef553"],
      previewHash: "a".repeat(64),
    };
    h.useStore.setState({
      state, activeTabId: h.TAB, reviewComposerReady: { [h.TAB]: true },
      reviewsByTab: { [h.TAB]: { epoch: selection.epoch, version: 1, threads: [] } },
      reviewLocalByTab: { [h.TAB]: { drafts: {}, messageIds: selection.messageIds, preview: selection } },
    });
    const send = () => h.useStore.getState().sendPrompt(h.TAB, REVIEW_PROSE, "follow_up", undefined, undefined, { reviewSelection: selection });
    try {
      Reflect.deleteProperty(backend, "nativeShareGetReview");
      await expect(send()).resolves.toBe(false);
      expect(h.sent).toHaveLength(0);
      Object.assign(backend, { nativeShareGetReview: async () => null });
      const sent = send();
      await expect(send()).resolves.toBe(false);
      expect(h.sent.filter(s => s.cmd.type === "prompt").map(s => s.cmd)).toEqual([{
        id: expect.any(String), type: "prompt", streamingBehavior: "followUp", message: REVIEW_PROSE, reviewSelection: selection,
      }]);
      await settleAll();
      await expect(sent).resolves.toBe(true);
    } finally {
      if (original) Object.defineProperty(backend, "nativeShareGetReview", original);
      else Reflect.deleteProperty(backend, "nativeShareGetReview");
      h.useStore.setState(previous);
    }
  });

  it("withdraws a participant's queued annotations privately and round-trips them on explicit send or interrupt", async () => {
    const annotations = [{ quote: "f.ts · old 7\n-foo()", comment: "[Bo · bb22] check @\u200bliteral ultrathink" }];
    const body = withAnnotationContext(REVIEW_PROSE, annotations);
    const wire = `[Member Alex]\n${body}`;
    const state = h.stateWithRecord("sess-1");
    state.guestSession = {
      guestId: "g-1", shareId: "link", tabId: h.TAB, role: "participant", displayName: "Alex", hostLabel: "Host",
    };
    h.useStore.setState({ state });
    const store = h.useStore.getState();
    store.applyRestoredDrafts(h.TAB, {
      steering: [], followUp: [{ text: wire, images: [] }], imagesDropped: false, truncated: false,
    });
    const queued = store.drainComposerQueue(h.TAB);
    expect(queued).toMatchObject({ text: [REVIEW_PROSE], annotations });
    expect(h.sent).toHaveLength(0);
    expect(historyToItems([{ role: "user", content: wire }])[0]).toMatchObject({
      kind: "user", guestSender: "Alex", text: REVIEW_PROSE, annotations,
    });
    const restored = { annotations: queued!.annotations };
    const sent = store.sendPrompt(h.TAB, "", "prompt", undefined, undefined, restored);
    expect(h.sent.find(s => s.cmd.type === "prompt")?.cmd.message).toEqual(withAnnotationContext("", annotations));
    await settleAll();
    await expect(sent).resolves.toBe(true);
    const interrupted = store.abortAndPrompt(h.TAB, REVIEW_PROSE, undefined, undefined, restored);
    expect(h.sent.find(s => s.cmd.type === "abort_and_prompt")?.cmd.message).toEqual(body);
    await settleAll();
    await expect(interrupted).resolves.toBe(true);
  });

  it("sendPrompt always sends the prompt frame, with steer as the streaming behaviour", async () => {
    const ready = h.useStore.getState().sendPrompt(h.TAB, "do the thing");
    // Phase 1 of auto-titling also sends on the first prompt, so select the
    // prompt frame by type rather than by position.
    const frame = h.sent.find((s) => s.cmd.type === "prompt");
    expect(frame).toBeDefined();
    expect(frame!.cmd).toMatchObject({
      type: "prompt",
      message: "do the thing",
      streamingBehavior: "steer",
    });
    await settleAll();
    await expect(ready).resolves.toBe(true);

    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "running" }) } });
    const steering = h.useStore.getState().sendPrompt(h.TAB, "actually, wait");
    const steerFrame = h.sent.find((s) => s.cmd.type === "prompt");
    expect(steerFrame!.cmd).toMatchObject({
      type: "prompt",
      message: "actually, wait",
      streamingBehavior: "steer",
    });
    await settleAll();
    await expect(steering).resolves.toBe(true);
  });

  it("sendPrompt returns false when no command is accepted (issue #283)", async () => {
    h.useStore.setState({ rpc: {} });
    await expect(h.useStore.getState().sendPrompt(h.TAB, "missing")).resolves.toBe(false);
    expect(h.sent).toHaveLength(0);

    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "starting" }) } });
    await expect(h.useStore.getState().sendPrompt(h.TAB, "starting")).resolves.toBe(false);
    expect(h.sent).toHaveLength(0);
    await expect(h.useStore.getState().compactSession(h.TAB)).resolves.toBe("failed");
    // A command never sent must not mark the transcript.
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
    await h.useStore.getState().exportHtml(h.TAB);
    expect(h.sent).toHaveLength(0);

    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "ready" }) } });
    const failed = h.useStore.getState().sendPrompt(h.TAB, "rejected");
    const promptFrame = h.sent.find((s) => s.cmd.type === "prompt");
    h.respond(h.TAB, promptFrame!.cmd, "prompt rejected", false);
    await expect(failed).resolves.toBe(false);
  });

  it("sendPrompt honours an explicit follow_up route while running", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "running" }) } });
    const promise = h.useStore
      .getState()
      .sendPrompt(h.TAB, "and then this", "follow_up");
    const followFrame = h.sent.find((s) => s.cmd.type === "prompt");
    expect(followFrame!.cmd).toMatchObject({
      type: "prompt",
      message: "and then this",
      streamingBehavior: "followUp",
    });
    await settleAll();
    await promise;
  });

  /** Acknowledges every command sent so far without draining the log:
   *  the wire order stays observable for the send-order assertions. */
  const ackAll = async (): Promise<void> => {
    const acked = new Set<Record<string, unknown>>();
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent) {
        if (acked.has(cmd)) continue;
        acked.add(cmd);
        h.respond(tabId, cmd, {});
      }
    }
  };

  it("sendPrompt titles at the user message commit, after the prompt frame", async () => {
    // issue #795: the ack must NOT dispatch — omp's `/rename` digest is
    // only non-empty once the user `message_start` frame carries the
    // message into history. The reducer fires the shot at that frame,
    // so on the wire `/rename` follows the prompt.
    const promise = h.useStore
      .getState()
      .sendPrompt(h.TAB, "Refactor the auth module");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Refactor the auth module",
    );
    await ackAll();
    await promise;
    expect(
      h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(0);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "message_start", message: { role: "user" } });
    await h.flushMicrotasks();
    const sent = h.sent.map((s) => s.cmd);
    const promptAt = sent.findIndex(
      (cmd) => cmd.type === "prompt" && cmd.message === "Refactor the auth module",
    );
    const renameAt = sent.findIndex(
      (cmd) => cmd.type === "prompt" && cmd.message === "/rename",
    );
    expect(promptAt).toBeGreaterThanOrEqual(0);
    expect(renameAt).toBeGreaterThan(promptAt);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
  });

  it("sendPrompt arms nothing and sends no /rename for a low-signal prompt", async () => {
    const promise = h.useStore.getState().sendPrompt(h.TAB, "hi!");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    await ackAll();
    await promise;
    expect(
      h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
  });

  it("abortAndPrompt titles at the user message commit", async () => {
    const abort = h.useStore.getState().abortAndPrompt(h.TAB, "Fix the flaky test");
    await ackAll();
    await abort;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "message_start", message: { role: "user" } });
    await h.flushMicrotasks();
    expect(
      h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
  });

  it("routes prompt and abort image handles and scratch paths without changing image objects", async () => {
    const images = [
      { type: "image" as const, data: "first", mimeType: "image/png" },
      { type: "image" as const, data: "second", mimeType: "image/webp" },
    ];
    const prompt = h.useStore.getState().sendPrompt(h.TAB, "compare", "steer", images);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe("compare");
    await h.flushMicrotasks();
    // Each image is saved on the session's host before the frame leaves (issue #993).
    expect(h.mockBackend.attachImage).toHaveBeenCalledWith(h.TAB, images[0]);
    expect(h.mockBackend.attachImage).toHaveBeenCalledWith(h.TAB, images[1]);
    const promptFrame = h.sent.find((sent) => sent.cmd.type === "prompt");
    expect(promptFrame?.cmd).toMatchObject({
      type: "prompt",
      message: `compare\n\n${TWO_IMAGE_CONTEXT.slice(0, -1)} The same images are saved as files, in the same order:\n/tmp/omp-ui-attach/png-copy\n/tmp/omp-ui-attach/webp-copy\n]`,
      streamingBehavior: "steer",
      images,
    });
    await settleAll();
    await prompt;

    // A host that cannot save them still gets the prompt, handles only.
    h.sent.length = 0;
    h.mockBackend.attachImage.mockRejectedValueOnce(new Error("unknown channel session:attachImage"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const abort = h.useStore.getState().abortAndPrompt(h.TAB, "inspect", [images[0]!]);
    await h.flushMicrotasks();
    warn.mockRestore();
    expect(h.sent[0]?.cmd).toMatchObject({
      type: "abort_and_prompt",
      message: `inspect\n\n${ONE_IMAGE_CONTEXT}`,
      images: [images[0]],
    });
    await settleAll();
    await abort;
  });

  it("runSlashCommand normalizes the leading slash and never titles", async () => {
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "advisor on");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/advisor on",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    await settleAll();
    await promise;
  });

  it("runSlashCommand /new opens a new session tab instead of prompting omp", async () => {
    h.backendState = h.stateWithRecord(null);
    const project = h.backendState.projects[0]!.project;
    project.lastAdvisor = true;
    project.lastAdvisorModel = null;
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({
      state: h.backendState,
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });

    await h.useStore.getState().runSlashCommand(h.TAB, "/new");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
    });
    expect(h.sent).toEqual([]); // nothing reached omp
    expect(h.useStore.getState().activeTabId).toBe("fresh-tab");
  });

  it("runSlashCommand forwards /new with arguments to omp", async () => {
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/new later");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/new later",
    });
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    await settleAll();
    await promise;
  });

  it("runSlashCommand /new falls back to omp when the tab is unknown", async () => {
    h.useStore.setState({ tabs: [] });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/new");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/new" });
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    await settleAll();
    await promise;
  });

  it("runSlashCommand /new in a chat tab starts another chat", async () => {
    const record = h.stateWithRecord(null).projects[0]!.sessions[0]!;
    const newChat = vi.fn(async () => "fresh-chat");
    h.useStore.setState({
      state: backendState({ chats: [{ ...record, chat: true }] }),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: record.projectCwd, hidden: false })],
      newChat,
    });

    await h.useStore.getState().runSlashCommand(h.TAB, "/new");

    expect(newChat).toHaveBeenCalledOnce();
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
  });

  // #927: bare /new must spawn on the tab's owning instance, not the local
  // main — the old call dropped the third argument and orphaned the session.
  it("runSlashCommand /new on a remote tab spawns on the owning instance", async () => {
    h.backendState = remoteOwnedState(h.TAB, "inst-1");
    h.useStore.setState({
      state: h.backendState,
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/remote/p",
          instanceId: "inst-1",
        }),
      ],
    });
    h.mockBackend.remoteInstanceRequest.mockImplementation(async (_id, channel) =>
      channel === "session:spawn" ? { tabId: "fresh-remote" } : { enabled: false, model: null },
    );
    h.mockBackend.fleetSpawnInteractive.mockResolvedValueOnce({
      tabId: "fresh-remote",
      mode: "rpc-ui",
      projectCwd: "/remote/p",
      ephemeralWorkspace: null,
      forwardedKeys: false,
    });

    await h.useStore.getState().runSlashCommand(h.TAB, "/new");

    // Never the local main: the request must carry the instance route via fleetSpawnInteractive.
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.fleetSpawnInteractive).toHaveBeenCalledWith(
      expect.objectContaining({
        machineKey: "inst-1",
        projectCwd: "/remote/p",
        remoteProjectCwd: "/remote/p",
        mode: "rpc-ui",
      }),
    );
    // The landed tab keeps its owner, so follow-up traffic follows it.
    expect(
      h.useStore.getState().tabs.find((tab) => tab.tabId === "fresh-remote")!.instanceId,
    ).toBe("inst-1");
    expect(h.useStore.getState().activeTabId).toBe("fresh-remote");
  });

  it("runSlashCommand /plan in a chat tab warns and never reaches omp", async () => {
    const record = h.stateWithRecord(null).projects[0]!.sessions[0]!;
    const appendNotice = vi.fn();
    h.useStore.setState({
      state: backendState({ chats: [{ ...record, chat: true }] }),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: record.projectCwd, hidden: false })],
      rpc: { [h.TAB]: rpcTabState() },
      appendNotice,
    });

    for (const line of ["/plan", "/plan off"]) {
      await h.useStore.getState().runSlashCommand(h.TAB, line);
    }

    expect(appendNotice).toHaveBeenCalledTimes(2);
    expect(appendNotice).toHaveBeenCalledWith(h.TAB, expect.any(String), "warn");
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]!.plan).toEqual(rpcTabState().plan);
  });

  it("runSlashCommand /plan toggles plan mode on instead of prompting omp", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      rpc: { [h.TAB]: rpcTabState() },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/plan");
    // The configured plan format rides the `on` command (issue #109).
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-plan on html",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    await settleAll();
    await promise;
  });

  it("runSlashCommand /plan on matches the bare toggle", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      rpc: { [h.TAB]: rpcTabState() },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/plan on");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-plan on html",
    });
    await settleAll();
    await promise;
  });

  it("runSlashCommand /plan carries the markdown format when that is the setting", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      rpc: { [h.TAB]: rpcTabState() },
      state: { ...h.stateWithRecord("s1"), planFormat: "md" },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/plan");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-plan on md",
    });
    await settleAll();
    await promise;
  });

  it("runSlashCommand /plan off exits plan mode", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      rpc: { [h.TAB]: rpcTabState() },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/plan off");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-plan off",
    });
    await settleAll();
    await promise;
  });

  it("runSlashCommand /no-plan exits plan mode", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      rpc: { [h.TAB]: rpcTabState() },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/no-plan");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-plan off",
    });
    await settleAll();
    await promise;
  });

  it("runSlashCommand forwards /plan with arguments to omp", async () => {
    const promise = h.useStore
      .getState()
      .runSlashCommand(h.TAB, "/plan rewrite auth");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/plan rewrite auth",
    });
    await settleAll();
    await promise;
  });

  it("runSlashCommand forwards /plan from a pty tab to its TUI", async () => {
    h.useStore.setState({
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "pty", projectCwd: "/p", hidden: false }),
      ],
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/plan");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/plan" });
    await settleAll();
    await promise;
  });

  /** Advertises commands so the echo path treats them as known (issue #241). */
  const seedCommands = (
    ...commands: Array<{ name: string; aliases?: string[] }>
  ): void => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          commands: commands.map((c) => ({ ...c, description: "" })),
        }),
      },
    });
  };

  it("runSlashCommand echoes an advertised command and settles done when no agent ran", async () => {
    seedCommands({ name: "usage" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/usage");
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      name: "usage",
      args: "",
      status: "running",
    });
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "done",
    });
  });

  it("runSlashCommand matches aliases and marks the row agent when a turn starts", async () => {
    seedCommands({ name: "usage", aliases: ["cost"] });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/cost this month");
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      name: "cost",
      args: "this month",
      status: "running",
    });
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: true });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "agent",
    });
  });

  it("refreshes usage after an advertised soft compact command", async () => {
    seedCommands({ name: "compact", aliases: ["shrink"] });
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          commands: [
            { name: "compact", aliases: ["shrink"], description: "" },
          ],
          session: {
            ...emptySessionRuntime(),
            contextUsage: {
              tokens: 210049,
              contextWindow: 256000,
              percent: 82.1,
            },
          },
        }),
      },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/shrink soft");
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await h.flushMicrotasks();
    const state = h.sent.find((s) => s.cmd.type === "get_state");
    const stats = h.sent.find((s) => s.cmd.type === "get_session_stats");
    expect(state).toBeDefined();
    expect(stats).toBeDefined();
    h.respond(h.TAB, state!.cmd, {
      contextUsage: { tokens: 47247, contextWindow: 256000, percent: 18.5 },
    });
    h.respond(h.TAB, stats!.cmd, {
      userMessages: 2,
      assistantMessages: 3,
      tokens: { input: 10, output: 20, total: 30 },
      cost: 0.5,
    });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(
      47247,
    );
  });

  it("does not refresh usage after a failed compact command", async () => {
    seedCommands({ name: "compact" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/compact soft");
    h.respond(h.TAB, h.sent[0]!.cmd, "compaction failed", false);
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "failed",
    });
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "get_session_stats")).toBe(false);
  });

  it("keeps a completed compact command when half the usage refresh fails", async () => {
    seedCommands({ name: "compact" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/compact soft");
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await h.flushMicrotasks();
    const state = h.sent.find((s) => s.cmd.type === "get_state");
    const stats = h.sent.find((s) => s.cmd.type === "get_session_stats");
    h.respond(h.TAB, state!.cmd, {
      contextUsage: { tokens: 47247, contextWindow: 256000, percent: 18.5 },
    });
    h.respond(h.TAB, stats!.cmd, "stats unavailable", false);
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "done",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(
      47247,
    );
  });

  it("runSlashCommand settles failed with omp's own error text", async () => {
    seedCommands({ name: "usage" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/usage");
    h.respond(h.TAB, h.sent[0]!.cmd, "prompt rejected while streaming", false);
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "failed",
      error: 'RPC command "prompt" failed: prompt rejected while streaming',
    });
  });

  it("a bare ack without agentInvoked stays running until prompt_result settles it", async () => {
    seedCommands({ name: "usage" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/usage");
    const cmd = h.sent[0]!.cmd;
    h.respond(h.TAB, cmd, {});
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "running",
    });
    // A foreign prompt_result must not settle it.
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "prompt_result", id: "other" });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      status: "running",
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "prompt_result",
      id: cmd.id,
      agentInvoked: false,
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "done",
    });
  });

  it("a bare ack settles to agent on the tab's next agent_start", async () => {
    seedCommands({ name: "commit" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/commit");
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    const row = h.useStore
      .getState()
      .rpc[h.TAB]!.items.find((i) => i.kind === "command");
    expect(row).toMatchObject({ kind: "command", status: "agent" });
  });

  it("an unadvertised /word forwards as a literal prompt with no command row", async () => {
    const promise = h.useStore
      .getState()
      .runSlashCommand(h.TAB, "/nonexistent-xyz do it");
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/nonexistent-xyz do it",
    });
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.some((i) => i.kind === "command"),
    ).toBe(false);
    await settleAll();
    await promise;
  });

  it("bare /mcp and /mcp list open the capabilities viewer instead of prompting omp", async () => {
    h.useStore.setState({
      // A record without a worktree: sessionCwd is its project root.
      state: h.stateWithRecord("sess-1", "live", null),
      capabilitiesViewer: null,
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
    });
    await h.useStore.getState().runSlashCommand(h.TAB, "/mcp");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().capabilitiesViewer).toEqual({
      scopeCwd: "/p",
      tabId: h.TAB,
      section: "mcp",
      instanceId: null,
    });
    h.useStore.getState().closeCapabilitiesViewer();
    await h.useStore.getState().runSlashCommand(h.TAB, "/mcp list");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().capabilitiesViewer).toEqual({
      scopeCwd: "/p",
      tabId: h.TAB,
      section: "mcp",
      instanceId: null,
    });
    h.useStore.getState().closeCapabilitiesViewer();
  });

  it("bare /mcp in a worktree session opens the viewer at the checkout (issue #325)", async () => {
    h.backendState = h.stateWithRecord("sess-1", "live", {
      path: "/wt",
      branch: "omp-ui/abc",
      base: "main",
    });
    h.useStore.setState({
      state: h.backendState,
      capabilitiesViewer: null,
      // The tab still carries the project root, so only the record's
      // worktree can produce /wt here.
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
    });
    await h.useStore.getState().runSlashCommand(h.TAB, "/mcp");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().capabilitiesViewer).toEqual({
      scopeCwd: "/wt",
      tabId: h.TAB,
      section: "mcp",
      instanceId: null,
    });
    h.useStore.getState().closeCapabilitiesViewer();
    await h.useStore.getState().runSlashCommand(h.TAB, "/mcp list");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().capabilitiesViewer).toEqual({
      scopeCwd: "/wt",
      tabId: h.TAB,
      section: "mcp",
      instanceId: null,
    });
    h.useStore.getState().closeCapabilitiesViewer();
  });

  it("bare /mcp falls back to the tab's project root when no record is loaded", async () => {
    h.useStore.setState({
      state: null,
      capabilitiesViewer: null,
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
    });
    await h.useStore.getState().runSlashCommand(h.TAB, "/mcp");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().capabilitiesViewer).toEqual({
      scopeCwd: "/p",
      tabId: h.TAB,
      section: "mcp",
      instanceId: null,
    });
    h.useStore.getState().closeCapabilitiesViewer();
  });

  it("other /mcp subcommands forward with the command lifecycle", async () => {
    h.useStore.setState({
      capabilitiesViewer: null,
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
    });
    seedCommands({ name: "mcp" });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/mcp reauth linear");
    expect(h.useStore.getState().capabilitiesViewer).toBeNull();
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "prompt",
      message: "/mcp reauth linear",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      name: "mcp",
      args: "reauth linear",
      status: "running",
    });
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      status: "done",
    });
  });

  it("/autoresearch lab and /autoresearch start open omp-ui's surfaces and send nothing", async () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
      state: { ...h.backendState, experimentsEnabled: true },
    });
    await h.useStore.getState().runSlashCommand(h.TAB, "/autoresearch lab");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().lab).toMatchObject({ projectCwd: "/p", instanceId: null });
    await h.useStore.getState().runSlashCommand(h.TAB, "/autoresearch start");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().experimentDialog).toEqual({ projectCwd: "/p", instanceId: null });
  });

  it("/autoresearch start <text> interviews in this tab and opens no dialog", async () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
      state: { ...h.backendState, experimentsEnabled: true },
    });
    h.sent.length = 0;
    const run = h.useStore.getState().runSlashCommand(h.TAB, "/autoresearch start make the tests faster");
    const prompts = h.sent.filter((s) => s.cmd.type === "prompt");
    expect(prompts).toHaveLength(1);
    expect(String(prompts[0]!.cmd.message)).toContain("propose_experiment");
    expect(String(prompts[0]!.cmd.message)).toContain("make the tests faster");
    expect(h.useStore.getState().experimentDialog).toBeNull();
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, { agentInvoked: true });
    await run;
  });

  it("/autoresearch start <text> reports an unmountable bridge instead of prompting", async () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
      state: { ...h.backendState, experimentsEnabled: true },
      rpc: {
        [h.TAB]: rpcTabState({
          autoresearch: {
            version: 1, processKey: "p", sessionId: "s", revision: 1, available: true, unavailable: null,
            mode: "off", goal: null, goalTruncated: false, lastTool: null,
            proposeUnavailable: "could not mount propose_experiment: pi.zod is missing",
          },
        }),
      },
    });
    h.sent.length = 0;
    await h.useStore.getState().runSlashCommand(h.TAB, "/autoresearch start go");
    expect(h.sent).toHaveLength(0);
    expect(h.errorMessages().at(-1)).toContain("propose_experiment");
  });

  it("every other /autoresearch line stays omp's command with the normal lifecycle", async () => {
    h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })] });
    seedCommands({ name: "autoresearch" });
    for (const line of ["/autoresearch", "/autoresearch off", "/autoresearch clear", "/autoresearch lab now"]) {
      h.sent.length = 0;
      const promise = h.useStore.getState().runSlashCommand(h.TAB, line);
      expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: line });
      expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
        kind: "command",
        name: "autoresearch",
        status: "running",
      });
      h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
      await promise;
    }
    expect(h.useStore.getState().lab).toBeNull();
    expect(h.useStore.getState().experimentDialog).toBeNull();
  });

  it("/autoresearch lab from a pty tab reaches its TUI untouched", async () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, mode: "pty", projectCwd: "/p" })],
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/autoresearch lab");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/autoresearch lab" });
    expect(h.useStore.getState().lab).toBeNull();
    await settleAll();
    await promise;
  });

  it("/autoresearch lab and start reach omp verbatim while the flag is off", async () => {
    h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })] });
    for (const line of ["/autoresearch lab", "/autoresearch start go"]) {
      h.sent.length = 0;
      const promise = h.useStore.getState().runSlashCommand(h.TAB, line);
      expect(h.sent.some((s) => s.cmd.type === "prompt" && s.cmd.message === line)).toBe(true);
      await settleAll();
      await promise;
    }
    expect(h.useStore.getState().lab).toBeNull();
    expect(h.useStore.getState().experimentDialog).toBeNull();
  });

  it("busy is true while a command is in flight and survives a concurrent one", async () => {
    const first = h.useStore.getState().rpcCommand(h.TAB, { type: "get_state" });
    const second = h.useStore
      .getState()
      .rpcCommand(h.TAB, { type: "get_session_stats" });
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(true);

    const [a, b] = h.sent.splice(0);
    h.respond(h.TAB, a!.cmd, {});
    await first;
    // One settled, one still outstanding — busy must not drop yet.
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(true);
    h.respond(h.TAB, b!.cmd, {});
    await second;
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
  });

  it("keeps busy ref-counted when one loud command times out beside another", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const timeout = h.useStore.getState().runSlashCommand(h.TAB, "/compact");
      await vi.advanceTimersByTimeAsync(5_000);
      const success = h.useStore.getState().setThinkingLevel(h.TAB, "high");
      const surviving = h.sent.at(-1)!.cmd;

      await vi.advanceTimersByTimeAsync(25_000);
      await timeout;
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
        message: expect.stringContaining('RPC command "prompt"'),
        kind: "command",
        fatal: false,
        command: "prompt",
        timeoutMs: 30_000,
        sessionStatus: "ready",
        liveState: "live",
        recovery: expect.stringMatching(
          /may still complete.*resending can duplicate work/,
        ),
      });
      expect(h.rpcCommandMachinery.snapshotPending(h.TAB).size).toBe(1);
      expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(true);
      expect(warn).toHaveBeenCalledOnce();

      h.respond(h.TAB, surviving, {});
      await success;
      expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("quiet commands never raise busy, so background sync can't strobe the sweeps", async () => {
    const promise = h.useStore
      .getState()
      .rpcCommand(h.TAB, { type: "get_subagents" }, { quiet: true });
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
    h.respond(h.TAB, h.sent.pop()!.cmd, { subagents: [] });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
  });

  it("a quiet timeout posts one dim notice and never paints the session failure (issue #302)", async () => {
    const T = "wedge-tab-1";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const promise = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await promise;
      const tab = h.useStore.getState().rpc[T]!;
      expect(tab.failure).toBeUndefined();
      expect(tab.busy).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        "[rpc] command timeout",
        expect.objectContaining({
          command: "get_subagents",
          pendingCommandCount: 0,
          pending: [],
        }),
      );
      const notices = tab.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!).toMatchObject({
        kind: "notice",
        level: "info",
        text: 'background "get_subagents" timed out after 30.0s — no other command in flight',
      });
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("coalesces repeated quiet timeouts in one wedge episode to a single notice (issue #302)", async () => {
    const T = "wedge-tab-2";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = h.useStore.getState().refreshState(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await first;
      const second = h.useStore.getState().refreshStats(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await second;
      const tab = h.useStore.getState().rpc[T]!;
      expect(tab.failure).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
      const notices = tab.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toContain('background "get_state" timed out after 30.0s');
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a quiet timeout names the command still holding the chain, beside its loud banner (issue #302)", async () => {
    const T = "wedge-tab-3";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Timeline (issue #302): compact t=0, heartbeat t=5, compact budget t=30,
      // heartbeat budget t=35.
      const wedge = h.useStore.getState().compactSession(T);
      await vi.advanceTimersByTimeAsync(5_000);
      const quiet = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(25_000);
      await wedge;
      const banner = h.useStore.getState().rpc[T]!.failure;
      expect(banner).toMatchObject({ command: "compact", kind: "command", fatal: false });
      await vi.advanceTimersByTimeAsync(5_000);
      await quiet;
      expect(h.useStore.getState().rpc[T]!.failure).toBe(banner);
      const notices = h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toBe(
        'background "get_subagents" timed out after 30.0s — queued behind compact (timed out 5.0s ago, response not yet observed)',
      );
      expect(warn).toHaveBeenNthCalledWith(
        1,
        "[rpc] command timeout",
        expect.objectContaining({
          command: "compact",
          pendingCommandCount: 1,
          pending: [{ command: "get_subagents", quiet: true, elapsedMs: 25_000 }],
        }),
      );
      expect(warn).toHaveBeenNthCalledWith(
        2,
        "[rpc] command timeout",
        expect.objectContaining({ command: "get_subagents", pending: [] }),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("the loud banner names the command holding omp's chain (issue #337)", async () => {
    const T = "wedge-tab-loud";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // compact t=0 (holds the chain), a second loud command t=5, compact
      // budget t=30, second budget t=35.
      const held = h.useStore.getState().compactSession(T);
      await vi.advanceTimersByTimeAsync(5_000);
      const queued = h.useStore.getState().setSteeringMode(T, "manual");
      await vi.advanceTimersByTimeAsync(25_000);
      await held;
      await vi.advanceTimersByTimeAsync(5_000);
      await queued;

      expect(h.useStore.getState().rpc[T]!.failure!.message).toBe(
        'RPC command "set_steering_mode" timed out after its 30.0s response budget' +
          " — queued behind compact (timed out 5.0s ago, response not yet observed)",
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("re-arms the quiet-failure notice on a quiet success; loud failures survive quiet timeouts (issue #302)", async () => {
    const T = "wedge-tab-4";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await first;
      const ok = h.useStore.getState().refreshState(T);
      h.respond(T, h.sent.pop()!.cmd, {});
      await ok;
      const second = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await second;
      expect(
        h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice"),
      ).toHaveLength(2);
      const failed = h.useStore.getState().setThinkingLevel(T, "high");
      h.respond(T, h.sent.pop()!.cmd, "unknown level", false);
      await failed;
      const transient = h.useStore.getState().rpc[T]!.failure;
      expect(transient).toBeDefined();
      const third = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await third;
      expect(h.useStore.getState().rpc[T]!.failure).toBe(transient);
      expect(
        h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice"),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a late response retires the timed-out holder before the quiet timeout attributes it (issue #302)", async () => {
    const T = "wedge-tab-5";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Timeline (issue #302): set_model t=0, heartbeat t=5, set_model budget t=30,
      // late response t=32, heartbeat budget t=35.
      const wedge = h.useStore.getState().rpcCommand(T, { type: "set_model" });
      const typed = expect(wedge).rejects.toBeInstanceOf(h.RpcCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(5_000);
      const quiet = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(27_000);
      await typed;
      // The holder's late response arrives before the victim's budget: the
      // chain provably moved past it, so attribution must not fire (issue #302).
      h.useStore.getState().handleRpcFrame(T, {
        type: "response",
        id: h.sent[0]!.cmd.id,
        command: "set_model",
        success: true,
        data: {},
      });
      await vi.advanceTimersByTimeAsync(3_000);
      await quiet;
      const notices = h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toBe(
        'background "get_subagents" timed out after 30.0s — no other command in flight',
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a bash success does not retire the attribution: it bypasses the serial chain (issue #302)", async () => {
    const T = "wedge-tab-6";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Timeline (issue #302): set_model t=0, its budget t=30, bash t=32
      // (completes at t=32), heartbeat t=32, heartbeat budget t=62.
      const wedge = h.useStore.getState().rpcCommand(T, { type: "set_model" });
      const typed = expect(wedge).rejects.toBeInstanceOf(h.RpcCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(32_000);
      await typed;
      const bash = h.useStore.getState().rpcCommand(T, { type: "bash", command: "true" });
      const bCmd = h.sent.at(-1)!.cmd;
      h.respond(T, bCmd, {});
      await bash; // completes — but it never queued, so it proves nothing (issue #302)
      const quiet = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(33_000);
      await quiet;
      const notices = h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toBe(
        'background "get_subagents" timed out after 30.0s — queued behind set_model (timed out 32.0s ago, response not yet observed)',
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a non-bash success retires earlier timeouts: the chain provably drained (issue #302)", async () => {
    const T = "wedge-tab-7";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Timeline (issue #302): set_model t=0, its budget t=30, set_steering_mode t=32
      // (completes at t=32), heartbeat t=32, heartbeat budget t=62.
      const wedge = h.useStore.getState().rpcCommand(T, { type: "set_model" });
      const typed = expect(wedge).rejects.toBeInstanceOf(h.RpcCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(32_000);
      await typed;
      const loud = h.useStore
        .getState()
        .rpcCommand(T, { type: "set_steering_mode", mode: "manual" });
      const lCmd = h.sent.at(-1)!.cmd;
      h.respond(T, lCmd, {});
      await loud; // its completion proves the chain drained past the wedge (issue #302)
      const quiet = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(33_000);
      await quiet;
      const notices = h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toBe(
        'background "get_subagents" timed out after 30.0s — no other command in flight',
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("attributes the earliest unretired timeout, the command executing while the rest queue (issue #302)", async () => {
    const T = "wedge-tab-8";
    h.useStore.setState({ rpc: { ...h.useStore.getState().rpc, [T]: rpcTabState() } });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Timeline (issue #302): set_model t=0, set_steering_mode t=10, heartbeat t=15;
      // budgets fire at t=30, t=40, t=45.
      const first = h.useStore.getState().rpcCommand(T, { type: "set_model" });
      const typedFirst = expect(first).rejects.toBeInstanceOf(h.RpcCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(10_000);
      const second = h.useStore
        .getState()
        .rpcCommand(T, { type: "set_steering_mode", mode: "manual" });
      const typedSecond = expect(second).rejects.toBeInstanceOf(h.RpcCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(5_000);
      const quiet = h.useStore.getState().refreshSubagents(T);
      await vi.advanceTimersByTimeAsync(30_000);
      await typedFirst;
      await typedSecond;
      await quiet;
      const notices = h.useStore.getState().rpc[T]!.items.filter((i) => i.kind === "notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toBe(
        'background "get_subagents" timed out after 30.0s — queued behind set_model (timed out 15.0s ago, response not yet observed)',
      );
      expect(notices[0]!.text).not.toContain("set_steering_mode");
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a loud command's busy survives an interleaved quiet one settling", async () => {
    const loud = h.useStore.getState().rpcCommand(h.TAB, { type: "compact" });
    const quiet = h.useStore
      .getState()
      .rpcCommand(h.TAB, { type: "get_state" }, { quiet: true });
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(true);

    const [a, b] = h.sent.splice(0);
    // The quiet one settles first — busy must hold for the loud one.
    h.respond(h.TAB, b!.cmd, {});
    await quiet;
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(true);
    h.respond(h.TAB, a!.cmd, {});
    await loud;
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
  });

  it("a failed command records a nonfatal command failure", async () => {
    const promise = h.useStore.getState().setThinkingLevel(h.TAB, "high");
    const cmd = h.sent.pop()!.cmd;
    h.respond(h.TAB, cmd, "unknown level", false);
    await expect(promise).resolves.toBeUndefined();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.failure).toMatchObject({
      message: 'RPC command "set_thinking_level" failed: unknown level',
      kind: "command",
      fatal: false,
      command: "set_thinking_level",
      liveState: "live",
      sessionStatus: "ready",
      recovery: expect.stringMatching(/Refresh state/),
    });
    // A rejected setting must not wedge a live tab into the error state.
    expect(tab.status).toBe("ready");
    expect(tab.session.thinkingLevel).toBeNull();
  });

  it("a quiet success preserves a nonfatal failure until a loud command succeeds", async () => {
    const failed = h.useStore.getState().setThinkingLevel(h.TAB, "high");
    h.respond(h.TAB, h.sent.pop()!.cmd, "unknown level", false);
    await failed;
    const transient = h.useStore.getState().rpc[h.TAB]!.failure;

    const refresh = h.useStore.getState().refreshState(h.TAB);
    h.respond(h.TAB, h.sent.pop()!.cmd, {});
    await refresh;
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toBe(transient);

    const recovered = h.useStore.getState().setThinkingLevel(h.TAB, "low");
    h.respond(h.TAB, h.sent.pop()!.cmd, {});
    await recovered;
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
  });

  describe("promoteQueuedMessage (issue #714)", () => {
    const wire = `look at this\n\n${ONE_IMAGE_CONTEXT}`;

    it("sends exactly the raw queue-chip text and nothing else when promoted", async () => {
      const promise = h.useStore.getState().promoteQueuedMessage(h.TAB, wire);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.cmd).toEqual({
        type: "promote_queued_message",
        message: wire,
        id: expect.anything(),
      });
      h.respond(h.TAB, h.sent.pop()!.cmd, { promoted: true });
      await promise;
      await h.flushMicrotasks();
      expect(h.sent).toEqual([]);
    });

    it("re-reads state when the message was already delivered", async () => {
      const promise = h.useStore.getState().promoteQueuedMessage(h.TAB, wire);
      h.respond(h.TAB, h.sent.pop()!.cmd, { promoted: false });
      await promise;
      expect(h.sent.map((s) => s.cmd.type)).toEqual(["get_state"]);
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
    });

    it("a rejection records a nonfatal failure and never falls back to prompt/steer", async () => {
      const promise = h.useStore.getState().promoteQueuedMessage(h.TAB, wire);
      h.respond(h.TAB, h.sent.pop()!.cmd, "unknown command", false);
      await promise;
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
        kind: "command",
        fatal: false,
        command: "promote_queued_message",
      });
      expect(h.sent).toEqual([]);
    });
  });

  describe("abortAgent queue restore (issue #776)", () => {
    /** A capabilities snapshot whose only relevant field is the version. */
    const gate = (ompVersion: string | null): CapabilitySnapshot => ({
      version: 1 as const,
      processKey: "p",
      sessionId: null,
      revision: 1,
      updatedAt: 0,
      ompVersion,
      skillCommandsEnabled: null,
      skills: { status: "unavailable", reason: "missing-api" },
      tools: { status: "unavailable", reason: "missing-api" },
      magicKeywords: { status: "available", items: [] },
      mcpResources: { status: "unavailable", reason: "missing-api" },
      toolControl: "unsupported",
      toolMutation: null,
      overrideMutation: null,
    });
    const seedVersion = (ompVersion: string | null): void => {
      h.useStore.setState({
        rpc: { [h.TAB]: rpcTabState({ status: "running", capabilities: gate(ompVersion) }) },
      });
    };
    const DOCUMENT_BLOCK = "<attached documents>\nspec.pdf: /tmp/spec.pdf\n</attached documents>";

    it("at omp 18.6.3+ sends abort_and_restore_queue and stages both queues oldest-first", async () => {
      seedVersion("18.14.0");
      const promise = h.useStore.getState().abortAgent(h.TAB);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.cmd).toEqual({ type: "abort_and_restore_queue", id: expect.anything() });
      h.respond(h.TAB, h.sent.pop()!.cmd, {
        steering: [{ text: `context only\n\n${TWO_IMAGE_CONTEXT}` }],
        followUp: [
          {
            text: `fix it\n\n${DOCUMENT_BLOCK}\n\n${TWO_IMAGE_CONTEXT}`,
            images: [{ type: "image", data: "QQ==", mimeType: "image/jpeg", detail: "low" }],
          },
        ],
      });
      await promise;
      await h.flushMicrotasks();
      // The chip count/list settle now via get_state, not at the next turn end.
      expect(h.sent.map((s) => s.cmd.type)).toEqual(["get_state"]);
      h.respond(h.TAB, h.sent.pop()!.cmd, {});
      await h.flushMicrotasks();
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().drainComposerQueue(h.TAB)).toEqual({
        images: [{ type: "image", data: "QQ==", mimeType: "image/jpeg" }],
        documents: [
          { type: "document", mimeType: "application/pdf", name: "spec.pdf", path: "/tmp/spec.pdf" },
        ],
        // The routing suffix is stripped from every entry: the draft gets one
        // fresh suffix at send. A blocks-only entry contributes no text line.
        text: ["context only", "fix it"],
      });
    });

    it("restores nothing on an empty queue and sends no other command", async () => {
      seedVersion("18.6.3");
      const promise = h.useStore.getState().abortAgent(h.TAB);
      h.respond(h.TAB, h.sent.pop()!.cmd, { steering: [], followUp: [] });
      await promise;
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[h.TAB]!.composerQueue).toBeUndefined();
      h.respond(h.TAB, h.sent.pop()!.cmd, {});
      expect(h.sent).toEqual([]);
    });

    it.each(["18.6.2", null])("below the gate (%s) sends the plain abort frame only", async (ompVersion) => {
      seedVersion(ompVersion);
      const promise = h.useStore.getState().abortAgent(h.TAB);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.cmd).toEqual({ type: "abort", id: expect.anything() });
      h.respond(h.TAB, h.sent.pop()!.cmd, {});
      await promise;
      await h.flushMicrotasks();
      expect(h.sent).toEqual([]);
    });

    it("a rejected verb records the failure and never retries with plain abort", async () => {
      seedVersion("18.14.0");
      const promise = h.useStore.getState().abortAgent(h.TAB);
      h.respond(h.TAB, h.sent.pop()!.cmd, "unknown command", false);
      await promise;
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
        kind: "command",
        fatal: false,
        command: "abort_and_restore_queue",
      });
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().rpc[h.TAB]!.composerQueue).toBeUndefined();
    });

    it("imagesDropped and truncated stage the text and tell the transcript why", async () => {
      seedVersion("18.14.0");
      const promise = h.useStore.getState().abortAgent(h.TAB);
      h.respond(h.TAB, h.sent.pop()!.cmd, {
        steering: [],
        followUp: [{ text: `with attachments\n\n${TWO_IMAGE_CONTEXT}` }],
        imagesDropped: true,
        truncated: true,
      });
      await promise;
      await h.flushMicrotasks();
      expect(h.useStore.getState().drainComposerQueue(h.TAB)).toEqual({
        images: [],
        text: ["with attachments"],
      });
      const texts = h
        .useStore.getState()
        .rpc[h.TAB]!.items.flatMap((i) => (i.kind === "notice" ? [i.text] : []));
      expect(texts.some((x) => x.includes("without their images"))).toBe(true);
      expect(texts.some((x) => x.includes("only the oldest fit"))).toBe(true);
    });
  });

  describe("editQueuedMessage (issue #776)", () => {
    const wire = `fix the parser\n\n<attached documents>\nspec.pdf: /tmp/spec.pdf\n</attached documents>`;

    it("sends the raw message and its queue, and stages text and documents on removal", async () => {
      const promise = h.useStore.getState().editQueuedMessage(h.TAB, wire, "followUp");
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.cmd).toEqual({
        type: "remove_queued_message",
        message: wire,
        queue: "followUp",
        id: expect.anything(),
      });
      h.respond(h.TAB, h.sent.pop()!.cmd, {
        removed: true,
        images: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
      });
      await promise;
      await h.flushMicrotasks();
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().drainComposerQueue(h.TAB)).toEqual({
        images: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
        documents: [
          { type: "document", mimeType: "application/pdf", name: "spec.pdf", path: "/tmp/spec.pdf" },
        ],
        text: ["fix the parser"],
      });
    });

    it("a removal that raced delivery re-reads state and stages nothing", async () => {
      const promise = h.useStore.getState().editQueuedMessage(h.TAB, "gone", "steering");
      h.respond(h.TAB, h.sent.pop()!.cmd, { removed: false });
      await promise;
      expect(h.sent.map((s) => s.cmd.type)).toEqual(["get_state"]);
      expect(h.useStore.getState().rpc[h.TAB]!.composerQueue).toBeUndefined();
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
    });

    it("a rejection records a nonfatal failure and sends nothing else", async () => {
      const promise = h.useStore.getState().editQueuedMessage(h.TAB, "x", "steering");
      h.respond(h.TAB, h.sent.pop()!.cmd, "unknown command", false);
      await promise;
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
        kind: "command",
        fatal: false,
        command: "remove_queued_message",
      });
      expect(h.sent).toEqual([]);
    });
  });

  it("setModel sends provider + modelId, not the whole model object", async () => {
    const model = {
      id: "claude-opus-5",
      name: "Opus 5",
      provider: "anthropic",
    };
    const promise = h.useStore.getState().setModel(h.TAB, model);
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "set_model",
      provider: "anthropic",
      modelId: "claude-opus-5",
    });
    await settleAll(model);
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.model).toMatchObject({
      id: "claude-opus-5",
    });
  });

  it("setModel remembers the model with the current thinking level", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), thinkingLevel: "high" },
        }),
      },
    });
    const model = {
      id: "claude-opus-5",
      name: "Opus 5",
      provider: "anthropic",
    };
    const promise = h.useStore.getState().setModel(h.TAB, model);
    await settleAll(model);
    await promise;
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "anthropic/claude-opus-5",
      "high",
    );
  });

  it("setThinkingLevel remembers the level without changing the main model", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({ model: { id: "m1", name: "M1", provider: "p" } }),
      },
    });
    const promise = h.useStore.getState().setThinkingLevel(h.TAB, "max");
    await settleAll({});
    await promise;
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "p/m1",
      "max",
    );
  });

  it("setThinkingLevel auto selects the automatic mode without overwriting the resolved level", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low" },
        }),
      },
    });
    const promise = h.useStore.getState().setThinkingLevel(h.TAB, "auto");
    expect(h.sent.at(-1)!.cmd).toMatchObject({
      type: "set_thinking_level",
      level: "auto",
    });
    await settleAll({});
    await promise;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.thinkingConfigured).toBe("auto");
    // The pill reads the selector; the resolved value waits for the next frame.
    expect(session.thinkingLevel).toBe("low");
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "p/m1",
      "auto",
    );
  });

  it("a concrete set clears the auto selector and persists the level", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    const promise = h.useStore.getState().setThinkingLevel(h.TAB, "xhigh");
    await settleAll({});
    await promise;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.thinkingLevel).toBe("xhigh");
    expect(session.thinkingConfigured).toBeNull();
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "p/m1",
      "xhigh",
    );
  });

  it("setModel under auto persists auto, not the resolved level", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    const model = { id: "claude-opus-5", name: "Opus 5", provider: "anthropic" };
    const promise = h.useStore.getState().setModel(h.TAB, model);
    await settleAll(model);
    await promise;
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "anthropic/claude-opus-5",
      "auto",
    );
  });

  it("refreshState under auto persists the selector, not get_state's resolved level", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    const promise = h.useStore.getState().refreshState(h.TAB);
    await settleAll({
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "low",
    });
    await promise;
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.session.thinkingLevel).toBe("low");
    expect(tab.session.thinkingConfigured).toBe("auto");
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "p/m1",
      "auto",
    );
  });

  it("setAdvisorModel persists the advisor tuple through one backend call", async () => {
    await h.useStore.getState().setAdvisorModel(h.TAB, "openrouter/a/b:high");
    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/a/b:high",
    );
  });

  it("newSession uses the persisted mode and restores the last advisor tuple", async () => {
    h.backendState = h.stateWithRecord(null);
    const project = h.backendState.projects[0]!.project;
    project.lastAdvisor = false;
    project.lastAdvisorModel = "openrouter/a/b:high";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "new-tab" });
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: "openrouter/a/b:high",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("newSession mode override wins without changing the persisted default", async () => {
    h.backendState = h.stateWithRecord(null);
    const project = h.backendState.projects[0]!.project;
    project.lastAdvisor = true;
    project.lastAdvisorModel = "openrouter/a/b:high";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "terminal-tab" });
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });

    await h.useStore.getState().newSession("/p", "pty");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "pty",
      advisor: true,
      advisorModel: "openrouter/a/b:high",
      cols: 80,
      rows: 24,
      worktree: null,
    });
    expect(h.mockBackend.setDefaultMode).not.toHaveBeenCalled();
  });

  it("newSession falls back to terminal mode without backend state", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fallback-tab" });
    h.useStore.setState({
      state: null,
      advisorDefaults: {
        "/p": { enabled: true, model: "openrouter/a/b:high" },
      },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "pty",
      advisor: true,
      advisorModel: "openrouter/a/b:high",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("newSession uses the app default advisor when the project has none (issue #174)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "default-on-tab" });
    h.useStore.setState({
      state: { ...h.stateWithRecord(null), defaultAdvisor: true },
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("the app default of false overrides omp config for new sessions (issue #174)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({
      tabId: "default-off-tab",
    });
    h.useStore.setState({
      state: h.stateWithRecord(null),
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("exportHtml pushes the returned path as a notice", async () => {
    const promise = h.useStore.getState().exportHtml(h.TAB);
    await settleAll({ path: "/tmp/session.html" });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({
        kind: "notice",
        text: "exported to /tmp/session.html",
        // The path rides along as data so the view can open/reveal the file
        // without parsing the text (issue #84).
        path: "/tmp/session.html",
      }),
    ]);
  });

  it.each([
    ["18.14.0", "exported to /tmp/session.html — opening it needs network access"],
    ["18.13.3", "exported to /tmp/session.html"],
  ])("exportHtml on omp %s says whether the file needs network access (issue #974)", async (ompVersion, text) => {
    // omp 18.14.0 packaged builds load the viewer from stencil.so at open time;
    // older harnesses embed it, and an unknown version claims neither.
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ capabilities: { ompVersion } as unknown as CapabilitySnapshot }) },
    });
    const promise = h.useStore.getState().exportHtml(h.TAB);
    await settleAll({ path: "/tmp/session.html" });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({ kind: "notice", text, path: "/tmp/session.html" }),
    ]);
  });

  it("exportHtml without a path in the response leaves a plain notice", async () => {
    const promise = h.useStore.getState().exportHtml(h.TAB);
    await settleAll({});
    await promise;
    const [item] = h.useStore.getState().rpc[h.TAB]!.items;
    expect(item).toMatchObject({ kind: "notice", text: "export finished" });
    expect(item).not.toHaveProperty("path");
  });

  it("compactSession marks the transcript without pasting the summary into it", async () => {
    const promise = h.useStore.getState().compactSession(h.TAB);
    await settleAll({ summary: "x".repeat(5000) });
    await promise;
    const { items } = h.useStore.getState().rpc[h.TAB]!;
    expect(items.map((i) => i.kind)).toEqual(["marker", "marker"]);
    expect(JSON.stringify(items)).not.toContain("xxxx");
  });

  it("compactSession reports omp's verdict, and a late ack settles the record (issue #336, #625)", async () => {
    const acked = h.useStore.getState().compactSession(h.TAB);
    await settleAll({ summary: "…" });
    await expect(acked).resolves.toBe("acked");
    // In-time path: exactly one completion marker, byte-identical to the old
    // transcript, and the record is already closed.
    const early = h.useStore.getState().rpc[h.TAB]!;
    expect(early.compacting).toBeUndefined();
    const closed = early.items.filter(
      (i): i is Extract<RenderItem, { kind: "marker" }> =>
        i.kind === "marker" && i.label.startsWith("context compacted"),
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ label: "context compacted" });

    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      h.sent.length = 0;
      const held = h.useStore.getState().compactSession(h.TAB);
      await vi.advanceTimersByTimeAsync(31_000);
      await expect(held).resolves.toBe("pending");
      expect(h.useStore.getState().rpc[h.TAB]!.compacting).toBeDefined();
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
        kind: "command",
        command: "compact",
      });
      // The stage-one marker stays in the transcript: count only what this
      // compaction closes.
      const beforeClose = h.useStore.getState().rpc[h.TAB]!.items.length;
      // The late response frame is the completion event: the banner retires,
      // the start marker closes with the duration, and usage refreshes.
      const compact = h.sent.find((s) => s.cmd.type === "compact")!;
      h.respond(h.TAB, compact.cmd, { summary: "…" });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.compacting).toBeUndefined();
      expect(tab.failure).toBeUndefined();
      const closes = tab.items.slice(beforeClose).filter(
        (i): i is Extract<RenderItem, { kind: "marker" }> =>
          i.kind === "marker" && i.label.startsWith("context compacted"),
      );
      expect(closes).toHaveLength(1);
      expect(closes[0]).toMatchObject({ label: "context compacted — 31.0s" });
      expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(true);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a late error response closes the compaction failed, banner intact and no completion marker (issue #625)", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const held = h.useStore.getState().compactSession(h.TAB);
      await vi.advanceTimersByTimeAsync(31_000);
      await expect(held).resolves.toBe("pending");
      const compact = h.sent.find((s) => s.cmd.type === "compact")!;
      h.respond(h.TAB, compact.cmd, "compaction refused", false);
      await h.flushMicrotasks();
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.compacting).toBeUndefined();
      expect(tab.failure).toMatchObject({ kind: "command", command: "compact" });
      const markers = tab.items.filter((i) => i.kind === "marker");
      expect(markers).toHaveLength(1);
      expect(markers[0]).toMatchObject({ label: "compacting context" });
      // A compaction that never happened claims no fresh usage.
      expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a second compactSession during one in flight reports without sending or marking (issue #625)", async () => {
    const first = h.useStore.getState().compactSession(h.TAB);
    await h.flushMicrotasks();
    // omp refuses a second compaction outright; the guard behind the disabled
    // button reports the in-flight one instead of re-sending.
    await expect(h.useStore.getState().compactSession(h.TAB)).resolves.toBe("failed");
    expect(h.sent.filter((s) => s.cmd.type === "compact")).toHaveLength(1);
    const markers = h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "marker");
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ label: "compacting context" });
    await settleAll({ summary: "…" });
    await first;
  });

  describe("automatic compaction usage convergence", () => {
    const seedUsage = (tokens = 210049): void => {
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            session: {
              ...emptySessionRuntime(),
              contextUsage: {
                tokens,
                contextWindow: 256000,
                percent: (tokens / 256000) * 100,
              },
            },
          }),
        },
      });
    };
    const stateRequests = (): Array<{ tabId: string; cmd: Record<string, unknown> }> =>
      h.sent.filter((request) => request.cmd.type === "get_state");
    const emitSuccessfulEnd = (tokensBefore = 210049): void =>
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_compaction_end",
        result: { tokensBefore },
      });

    it("waits through a stale first snapshot and applies the reduced state", async () => {
      vi.useFakeTimers();
      try {
        seedUsage();
        emitSuccessfulEnd();
        await h.flushMicrotasks();
        expect(stateRequests()).toHaveLength(1);
        expect(h.sent.filter((request) => request.cmd.type === "get_session_stats")).toHaveLength(1);
        h.respond(h.TAB, stateRequests()[0]!.cmd, {
          contextUsage: { tokens: 210049, contextWindow: 256000, percent: 82.1 },
        });
        await h.flushMicrotasks();
        expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(210049);
        await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS);
        expect(stateRequests()).toHaveLength(2);
        h.respond(h.TAB, stateRequests()[1]!.cmd, {
          contextUsage: { tokens: 47247, contextWindow: 256000, percent: 18.5 },
        });
        await h.flushMicrotasks();
        expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(47247);
        expect(h.useStore.getState().rpc[h.TAB]!.items).toContainEqual(
          expect.objectContaining({
            kind: "marker",
            label: "auto-compaction finished",
            tone: "copper",
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("applies a reduced first snapshot without scheduling a retry", async () => {
      vi.useFakeTimers();
      try {
        seedUsage();
        emitSuccessfulEnd();
        await h.flushMicrotasks();
        h.respond(h.TAB, stateRequests()[0]!.cmd, {
          contextUsage: { tokens: 47247, contextWindow: 256000, percent: 18.5 },
        });
        await h.flushMicrotasks();
        await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS * 2);
        expect(stateRequests()).toHaveLength(1);
        expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(47247);
      } finally {
        vi.useRealTimers();
      }
    });

    it("bounds stale and failed snapshots to the configured attempt count", async () => {
      vi.useFakeTimers();
      try {
        seedUsage();
        emitSuccessfulEnd();
        await h.flushMicrotasks();
        for (let attempt = 0; attempt < h.COMPACTION_USAGE_MAX_ATTEMPTS; attempt++) {
          const request = stateRequests()[attempt]!;
          h.respond(
            h.TAB,
            request.cmd,
            attempt % 2 === 0
              ? { contextUsage: { tokens: 210049, contextWindow: 256000, percent: 82.1 } }
              : "not ready",
            attempt % 2 === 0,
          );
          await h.flushMicrotasks();
          await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS);
        }
        expect(stateRequests()).toHaveLength(h.COMPACTION_USAGE_MAX_ATTEMPTS);
        await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS * 10);
        expect(stateRequests()).toHaveLength(h.COMPACTION_USAGE_MAX_ATTEMPTS);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not apply a response from a superseded compaction", async () => {
      vi.useFakeTimers();
      try {
        seedUsage();
        emitSuccessfulEnd();
        await h.flushMicrotasks();
        emitSuccessfulEnd(180000);
        await h.flushMicrotasks();
        const [older, newer] = stateRequests();
        h.respond(h.TAB, newer!.cmd, {
          contextUsage: { tokens: 50000, contextWindow: 256000, percent: 19.5 },
        });
        await h.flushMicrotasks();
        h.respond(h.TAB, older!.cmd, {
          contextUsage: { tokens: 40000, contextWindow: 256000, percent: 15.6 },
        });
        await h.flushMicrotasks();
        await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS * 2);
        expect(h.useStore.getState().rpc[h.TAB]!.session.contextUsage?.tokens).toBe(50000);
        expect(stateRequests()).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps one-shot behavior for aborted or malformed ends", async () => {
      vi.useFakeTimers();
      try {
        for (const frame of [
          { type: "auto_compaction_end", aborted: true, result: { tokensBefore: 210049 } },
          { type: "auto_compaction_end" },
        ]) {
          h.sent.length = 0;
          seedUsage();
          h.useStore.getState().handleRpcFrame(h.TAB, frame);
          await h.flushMicrotasks();
          expect(stateRequests()).toHaveLength(1);
          expect(h.sent.filter((request) => request.cmd.type === "get_session_stats")).toHaveLength(1);
          h.respond(h.TAB, stateRequests()[0]!.cmd, {});
          await h.flushMicrotasks();
          await vi.advanceTimersByTimeAsync(h.COMPACTION_USAGE_RETRY_MS * 10);
          expect(stateRequests()).toHaveLength(1);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("forkIntoNewTab forks the transcript into a new tab and leaves the source untouched (issue #83)", async () => {
    const forked = {
      ...h.stateWithRecord("sess-fork").projects[0]!.sessions[0]!,
      tabId: "tab-fork",
    };
    h.backendState.projects[0]!.sessions.push(forked);
    h.mockBackend.forkSession.mockResolvedValueOnce({ tabId: "tab-fork" });
    h.useStore.setState({
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
    });

    await h.useStore.getState().forkIntoNewTab(h.TAB);

    expect(h.mockBackend.forkSession).toHaveBeenCalledWith(h.TAB);
    // The fork opens through the normal resume path and takes focus.
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: "tab-fork",
      cols: 80,
      rows: 24,
    });
    expect(h.useStore.getState().activeTabId).toBe("tab-fork");
    expect(h.useStore.getState().tabs.map((t) => t.tabId)).toEqual([
      h.TAB,
      "tab-fork",
    ]);
    // The source tab's transcript and runtime are exactly as they were.
    expect(h.useStore.getState().rpc[h.TAB]).toEqual(rpcTabState());
  });

  it("a failed branch reports the backend reason and changes nothing", async () => {
    h.mockBackend.forkSession.mockRejectedValueOnce(
      new Error("this session has no transcript to fork yet"),
    );
    h.useStore.setState({ activeTabId: h.TAB });

    await h.useStore.getState().forkIntoNewTab(h.TAB);

    expect(h.errorMessages()).toEqual(["this session has no transcript to fork yet"]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().activeTabId).toBe(h.TAB);
  });

  it("setTodos sends phases with tasks and re-reads the server's copy", async () => {
    const phases = [
      { phase: "Build", tasks: [{ content: "wire it", status: "pending" }] },
    ];
    const promise = h.useStore.getState().setTodos(h.TAB, phases);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "set_todos", phases });
    await settleAll({ todoPhases: phases });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.todos).toEqual(phases);
  });

  it("refreshSubagents parses the roster", async () => {
    const promise = h.useStore.getState().refreshSubagents(h.TAB);
    await settleAll({
      subagents: [
        {
          id: "s1",
          agent: "scout",
          status: "running",
          description: "map the store",
        },
        { agent: "nameless" },
      ],
    });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.subagents).toEqual([
      {
        id: "s1",
        name: undefined,
        agent: "scout",
        status: "running",
        label: "map the store",
      },
    ]);
  });

  it("toggleConsole flips one tab's drawer without touching another's (issue #33)", () => {
    h.useStore.setState({ consoleOpen: {} });
    h.useStore.getState().toggleConsole(h.TAB);
    expect(h.useStore.getState().consoleOpen[h.TAB]).toBe(true);
    expect(h.useStore.getState().consoleOpen[`${h.TAB}-other`]).toBeUndefined();
    h.useStore.getState().toggleConsole(h.TAB);
    expect(h.useStore.getState().consoleOpen[h.TAB]).toBe(false);
  });

  it("openSearch/closeSearch set and clear one tab's find bar without touching another's (issue #270)", () => {
    h.useStore.setState({ searchOpen: {} });
    h.useStore.getState().openSearch(h.TAB);
    expect(h.useStore.getState().searchOpen[h.TAB]).toBe(true);
    expect(h.useStore.getState().searchOpen[`${h.TAB}-other`]).toBeUndefined();
    h.useStore.getState().closeSearch(h.TAB);
    expect(h.useStore.getState().searchOpen[h.TAB]).toBe(false);
    expect(h.useStore.getState().searchOpen[`${h.TAB}-other`]).toBeUndefined();
  });

  it("setSessionSnoozed parks through the backend and surfaces a rejection via reportError (issue #935)", async () => {
    await h.useStore.getState().setSessionSnoozed(h.TAB, true);
    expect(h.mockBackend.setSessionSnoozed).toHaveBeenCalledWith(h.TAB, true);

    h.mockBackend.setSessionSnoozed.mockRejectedValueOnce(new Error("unknown channel"));
    await h.useStore.getState().setSessionSnoozed(h.TAB, false);
    expect(h.errorMessages()).toHaveLength(1);
    expect(h.errorMessages()[0]).toContain("unknown channel");
  });
});

describe("project default models (issue #257)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  /** Review frame whose plan file read resolves — fresh spawns seed from it. */
  const openReviewWithPlan = (id: string) => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id,
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "t",
          planFilePath: "local://p.md",
          planAbsPath: "/lineage/local/p.md",
        }),
    });
  };

  it("newSession boots the pinned advisor model ahead of last-used memory", async () => {
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.lastAdvisor = true;
    project.lastAdvisorModel = "last/advisor";
    project.defaultAdvisorModel = "pin/advisor:high";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "pin-tab" });
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "pin/advisor:high",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("newSession falls back to the last-used advisor model when the pin is null", async () => {
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.lastAdvisor = true;
    project.lastAdvisorModel = "last/advisor";
    project.defaultAdvisorModel = null;
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "last-tab" });
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "last/advisor",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("newSession falls back to omp's configured advisor model when no app state exists", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "cfg-tab" });
    h.useStore.setState({
      state: null,
      advisorDefaults: { "/p": { enabled: true, model: "openrouter/a/b:high" } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "pty",
      advisor: true,
      advisorModel: "openrouter/a/b:high",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("keeps the pinned advisor model while the on/off chain resolves off", async () => {
    // Inert-while-off is intended: the pin is a model value, and advisor
    // on/off keeps its own chain (issue #174).
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.lastAdvisor = false;
    project.defaultAdvisorModel = "p/pin";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "dormant-tab" });
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: "p/pin",
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("plan dispatch in a fresh session: the staged advisor tuple beats the pin", async () => {
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.defaultAdvisorModel = "pin/advisor";
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    openReviewWithPlan("pd1");
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).not.toBeNull();
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-staged" });
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      advisor: true,
      advisorModel: "staged/advisor",
    });
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "staged/advisor",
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
  });

  it("plan dispatch in a fresh session: the pin wins the fallback branch", async () => {
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.lastAdvisorModel = "last/advisor";
    project.defaultAdvisorModel = "pin/advisor";
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });
    openReviewWithPlan("pd2");
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).not.toBeNull();
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-pin" });
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: "pin/advisor",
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
  });

  it("plan dispatch in a worktree session: the spec and staged advisor ride one spawn", async () => {
    const state = h.stateWithRecord(null);
    const project = state.projects[0]!.project;
    project.defaultAdvisorModel = "pin/advisor";
    h.useStore.setState({
      state,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    openReviewWithPlan("pd-wt");
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).not.toBeNull();
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "wt-staged" });
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      worktree: { branch: "omp-ui/cafebabe", baseRef: "main", baseBranch: null },
      advisor: true,
      advisorModel: "staged/advisor",
    });
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "staged/advisor",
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
  });

  it("pin setters forward to the backend channel", async () => {
    await h.useStore.getState().setProjectDefaultModel("/p", "p/m");
    expect(h.mockBackend.setProjectDefaultModel).toHaveBeenCalledWith("/p", "p/m");
    await h.useStore.getState().setProjectDefaultAdvisorModel("/p", null);
    expect(h.mockBackend.setProjectDefaultAdvisorModel).toHaveBeenCalledWith("/p", null);
  });
});

describe("re-titling (issues #433, #788)", () => {
  const exchange = (): RenderItem[] => [
    { kind: "user", id: "u1", text: "the login button is broken on mobile" },
    {
      kind: "assistant",
      id: "a1",
      text: "the target collapses under the sheet",
      thinking: "",
      narration: "",
      streaming: false,
    },
  ];

  const seeded = (): void => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          items: exchange(),
          commands: [{ name: "rename", description: "" }],
        }),
      },
    });
  };

  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState });
    seeded();
    h.sent.length = 0;
  });

  it("runs /rename through the command row, not a client generator", async () => {
    const run = h.useStore.getState().regenerateSessionTitle(h.TAB);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/rename" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await run;
    // The transcript carries the command row; its settle is the feedback.
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.at(-1),
    ).toMatchObject({ kind: "command", name: "rename" });
  });

  it("notices a dormant session instead of writing through no process", async () => {
    h.backendState = h.stateWithRecord("sess-1", "dormant");
    h.useStore.setState({ state: h.backendState });
    await h.useStore.getState().regenerateSessionTitle(h.TAB);
    expect(h.sent).toHaveLength(0);
    expect(h.errorMessages().at(-1)).toContain("not running");
  });
});

describe("auto-title marker on rename paths (issue #804)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({ commands: [{ name: "rename", description: "" }] }),
      },
    });
    h.sent.length = 0;
  });

  it("renameSessionTo clears the auto-title marker after a successful ack", async () => {
    const promise = h.useStore.getState().renameSessionTo(h.TAB, "My name");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "set_session_name", name: "My name" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
    // A user-chosen name is final: the registry mirror must stop refreshing
    // auto-titles for this session.
    expect(h.mockBackend.setSessionAutoTitled).toHaveBeenCalledWith(h.TAB, false);
  });

  it("a failed set_session_name ack never touches the marker", async () => {
    const promise = h.useStore.getState().renameSessionTo(h.TAB, "My name");
    h.respond(h.TAB, h.sent[0]!.cmd, "rename failed", false);
    await promise;
    // Early return on the null ack: the marker stays exactly as it was.
    expect(h.mockBackend.setSessionAutoTitled).not.toHaveBeenCalled();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
  });

  it("regenerateSessionTitle re-arms the marker after dispatching /rename", async () => {
    const run = h.useStore.getState().regenerateSessionTitle(h.TAB);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/rename" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await run;
    // The generator's name is an auto-title again: replans must keep it fresh.
    expect(h.mockBackend.setSessionAutoTitled).toHaveBeenCalledWith(h.TAB, true);
  });
});

describe("reconcilePendingDialogs (issue #555)", () => {
  /** The harness record with its summary `pendingDialogs` set to `frames`. */
  const stateWithDialogs = (
    frames: Array<Record<string, unknown>> | undefined,
  ): typeof h.backendState => {
    const base = h.stateWithRecord("sess-1");
    const rec = { ...base.projects[0]!.sessions[0]! };
    if (frames === undefined) delete rec.pendingDialogs;
    else rec.pendingDialogs = frames;
    return {
      ...base,
      projects: [{ ...base.projects[0]!, sessions: [rec] }],
    };
  };

  const dialog = (id: string): Record<string, unknown> => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: "Pick an option",
  });

  const ids = (queue: unknown[]): unknown[] =>
    queue.map((q) => (typeof q === "object" && q !== null && "id" in q ? q.id : undefined));
  beforeEach(() => {
    h.sent.length = 0;
  });

  it("hydrates an empty queue from the record list, in order", () => {
    const state = stateWithDialogs([dialog("q1"), dialog("q2")]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(ids(h.useStore.getState().rpc[h.TAB]!.extensionQueue)).toEqual([
      "q1",
      "q2",
    ]);
  });

  it("clears a stale queue the record says is settled", () => {
    const local = dialog("q1");
    const state = stateWithDialogs([]);
    h.useStore.setState({
      state,
      rpc: { [h.TAB]: rpcTabState({ extensionQueue: [local] }) },
    });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toEqual([]);
  });

  it("drops the frame a sibling answered and keeps the rest in order", () => {
    const q1 = dialog("q1");
    const q2 = dialog("q2");
    const state = stateWithDialogs([q2]);
    h.useStore.setState({
      state,
      rpc: { [h.TAB]: rpcTabState({ extensionQueue: [q1, q2] }) },
    });
    h.useStore.getState().reconcilePendingDialogs(state);
    const queue = h.useStore.getState().rpc[h.TAB]!.extensionQueue;
    expect(ids(queue)).toEqual(["q2"]);
  });

  it("is idempotent: an identical id sequence patches nothing", () => {
    const local = dialog("q1");
    const state = stateWithDialogs([dialog("q1")]);
    h.useStore.setState({
      state,
      rpc: { [h.TAB]: rpcTabState({ extensionQueue: [local] }) },
    });
    const before = h.useStore.getState().rpc[h.TAB]!.extensionQueue;
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toBe(before);
  });

  it("leaves the queue alone when the host published no list", () => {
    const state = stateWithDialogs(undefined);
    const local = dialog("q1");
    h.useStore.setState({
      state,
      rpc: { [h.TAB]: rpcTabState({ extensionQueue: [local] }) },
    });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toEqual([local]);
  });

  const PROPOSED: ExperimentProposal = {
    goal: "faster",
    metric: "t",
    unit: "",
    direction: "lower",
    command: null,
    scopePaths: [],
    offLimits: [],
    constraints: [],
    maxIterations: null,
    brief: null,
  };
  const proposalDialog = (id: string): Record<string, unknown> => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: EXPERIMENT_PROPOSAL_SENTINEL + JSON.stringify(PROPOSED),
  });

  it("hydrates a held proposal and keeps it out of the queue, idempotently", () => {
    h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })], experimentDialog: null });
    const q = dialog("q1");
    const prop = proposalDialog("p1");
    const state = stateWithDialogs([q, prop]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().reconcilePendingDialogs(state);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(ids(tab.extensionQueue)).toEqual(["q1"]);
    expect(tab.experimentProposal).toMatchObject({ frame: prop, proposal: { goal: "faster" } });
    expect(h.useStore.getState().experimentDialog).toMatchObject({ proposalTabId: h.TAB });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toBe(tab.extensionQueue);
    expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).toBe(tab.experimentProposal);
    h.useStore.setState({ tabs: [], experimentDialog: null });
  });

  it("drops a proposal the summary no longer lists", () => {
    const held = { proposal: PROPOSED, frame: proposalDialog("p1") };
    const state = stateWithDialogs([]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState({ experimentProposal: held }) } });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).toBeNull();
  });

  // Approvals (issue #681): main counts the select as a plain blocking dialog
  // while the renderer splits it into approvalPrompt — same id-based compare.
  const approvalDialog = (
    id: string,
    tool = "Bash",
    options: string[] = ["Approve", "Deny"],
  ): Record<string, unknown> => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `Allow tool: ${tool}\nls -la`,
    options,
  });
  const emptyPrompt = {
    toolName: "Bash",
    origin: null,
    reason: null,
    details: [],
    providerSafety: [],
    sessionLabel: null,
    grants: [],
    restrictedFolder: null,
  };

  it("hydrates a held approval and keeps it out of the queue, idempotently", () => {
    const q = dialog("q1");
    const appr = approvalDialog("a1");
    const state = stateWithDialogs([q, appr]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().reconcilePendingDialogs(state);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(ids(tab.extensionQueue)).toEqual(["q1"]);
    expect(tab.approvalPrompt).toMatchObject({ frame: appr, prompt: { toolName: "Bash" } });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toBe(tab.extensionQueue);
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBe(tab.approvalPrompt);
  });

  it("drops an approval the summary no longer lists", () => {
    const held = { prompt: emptyPrompt, frame: approvalDialog("a1") };
    const state = stateWithDialogs([]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState({ approvalPrompt: held }) } });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
  });

  it("reconciles the next stacked approval once a sibling answers the held one", () => {
    const state = stateWithDialogs([
      approvalDialog("a2", "Edit", ["Approve", "Approve Edit for this session", "Deny"]),
    ]);
    // Each frame carries its own session subject; the promoted one must not
    // inherit the answered frame's label (issue #883 edge case).
    const held = {
      prompt: { ...emptyPrompt, sessionLabel: "Approve Bash for this session" },
      frame: approvalDialog("a1", "Bash", ["Approve", "Approve Bash for this session", "Deny"]),
    };
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState({ approvalPrompt: held }) } });
    h.useStore.getState().reconcilePendingDialogs(state);
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toMatchObject({
      frame: { id: "a2" },
      prompt: { toolName: "Edit", sessionLabel: "Approve Edit for this session" },
    });
  });

  it("answerApprovalPrompt sends the exact verdict and skips the send after exit", () => {
    const frame = approvalDialog("a1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().acceptApprovalPrompt(h.TAB, emptyPrompt, frame);

    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "deny")).toBe(true);
    expect(h.sent.at(-1)).toMatchObject({
      tabId: h.TAB,
      cmd: { type: "extension_ui_response", id: "a1", value: "Deny" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
    // Nothing held: the card's second click is a no-op.
    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "once")).toBe(false);

    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ approvalPrompt: { prompt: emptyPrompt, frame } }) }, exited: { [h.TAB]: 1 } });
    const before = h.sent.length;
    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "once")).toBe(true);
    expect(h.sent.length).toBe(before); // the process is gone; nothing to release
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
  });

  it("answers session with the held prompt's verbatim label (issue #883)", () => {
    const frame = approvalDialog("a1", "Bash", ["Approve", "Approve Bash for this session", "Deny"]);
    const prompt = { ...emptyPrompt, sessionLabel: "Approve Bash for this session" };
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().acceptApprovalPrompt(h.TAB, prompt, frame);

    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "session")).toBe(true);
    expect(h.sent.at(-1)).toMatchObject({
      tabId: h.TAB,
      cmd: { type: "extension_ui_response", id: "a1", value: "Approve Bash for this session" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
  });

  it("refuses a session answer on the two-option shape without touching the hold", () => {
    const frame = approvalDialog("a1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState({ approvalPrompt: { prompt: emptyPrompt, frame } }) } });
    const before = h.sent.length;
    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "session")).toBe(false);
    // The null guard precedes the send AND the clear — the hold stays answerable.
    expect(h.sent.length).toBe(before);
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).not.toBeNull();
  });

  // Ask and remember (issue #950): omp 18.12.3's grant-shaped select.
  const GRANT_OPTIONS = [
    "Approve Directory: /p/src",
    "Approve File",
    "Always Approve Directory: /p/src",
    "Always Approve File",
    "Approve Once",
    "Deny",
  ];
  const grantPrompt = {
    ...emptyPrompt,
    toolName: "read",
    grants: [
      { scope: "folder" as const, label: "Approve Directory: /p/src", alwaysLabel: "Always Approve Directory: /p/src" },
      { scope: "target" as const, label: "Approve File", alwaysLabel: "Always Approve File" },
    ],
  };

  it("answers an always grant with the frame's verbatim always-label (issue #950)", () => {
    const frame = approvalDialog("a1", "read", GRANT_OPTIONS);
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().acceptApprovalPrompt(h.TAB, grantPrompt, frame);

    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, { grant: "folder", always: true })).toBe(true);
    expect(h.sent.at(-1)).toMatchObject({
      tabId: h.TAB,
      cmd: { type: "extension_ui_response", id: "a1", value: "Always Approve Directory: /p/src" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
  });

  it("refuses a grant answer on a frame without grants and keeps the hold (issue #950)", () => {
    const frame = approvalDialog("a1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState({ approvalPrompt: { prompt: emptyPrompt, frame } }) } });
    const before = h.sent.length;
    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, { grant: "target", always: false })).toBe(false);
    expect(h.sent.length).toBe(before);
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).not.toBeNull();
  });

  it("hydrates a grant-shaped pending approval, not the queue (issue #950)", () => {
    const appr = approvalDialog("a1", "read", GRANT_OPTIONS);
    const state = stateWithDialogs([appr]);
    h.useStore.setState({ state, rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().reconcilePendingDialogs(state);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.extensionQueue).toHaveLength(0);
    expect(tab.approvalPrompt).toMatchObject({ frame: appr, prompt: { toolName: "read", grants: grantPrompt.grants } });
  });

  it("denyApprovalWithReason sends the bridge command and returns without fallback when dismissed (#1971)", async () => {
    const frame = { ...approvalDialog("a1", "bash"), toolCallId: "call-1" };
    const prompt = { ...emptyPrompt, toolCallId: "call-1" };
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          commands: [{ name: "omp-ui-approval", description: "" }],
          approvalPrompt: { prompt, frame },
        }),
      },
    });
    const pending = h.useStore.getState().denyApprovalWithReason(h.TAB, "use rg instead");
    await Promise.resolve();
    // Simulate omp cancelling the dialog after the bridge resolves it.
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, [h.TAB]: { ...s.rpc[h.TAB]!, approvalPrompt: null } },
    }));
    await pending;
    expect(h.sent.some((m) => (m.cmd as { type?: string }).type === "extension_ui_response")).toBe(false);
    expect(
      h.sent.some(
        (m) =>
          (m.cmd as { type?: string; message?: string }).type === "prompt" &&
          String((m.cmd as { message?: string }).message).includes("/omp-ui-approval") &&
          String((m.cmd as { message?: string }).message).includes("use rg instead"),
      ),
    ).toBe(true);
  });

  it("denyApprovalWithReason falls back to plain Deny on timeout, and does not deny a newer approval (#1971)", async () => {
    vi.useFakeTimers();
    try {
      const frame1 = { ...approvalDialog("a1", "bash"), toolCallId: "call-1" };
      const prompt1 = { ...emptyPrompt, toolCallId: "call-1" };
      h.useStore.setState({
        state: h.backendState,
        rpc: { [h.TAB]: rpcTabState({ approvalPrompt: { prompt: prompt1, frame: frame1 } }) },
      });
      const p1 = h.useStore.getState().denyApprovalWithReason(h.TAB, "no");
      await vi.advanceTimersByTimeAsync(3_100);
      await p1;
      expect(h.sent.at(-1)).toMatchObject({
        tabId: h.TAB,
        cmd: { type: "extension_ui_response", id: "a1", value: "Deny" },
      });

      // Second case: a new approval arrives before timeout; must not be denied.
      h.sent.length = 0;
      const frame2 = { ...approvalDialog("a2", "bash"), toolCallId: "call-2" };
      const prompt2 = { ...emptyPrompt, toolCallId: "call-2" };
      const frame3 = { ...approvalDialog("a3", "bash"), toolCallId: "call-3" };
      const prompt3 = { ...emptyPrompt, toolCallId: "call-3" };
      h.useStore.setState({
        state: h.backendState,
        rpc: { [h.TAB]: rpcTabState({ approvalPrompt: { prompt: prompt2, frame: frame2 } }) },
      });
      const p2 = h.useStore.getState().denyApprovalWithReason(h.TAB, "no");
      h.useStore.setState((s) => ({
        rpc: { ...s.rpc, [h.TAB]: { ...s.rpc[h.TAB]!, approvalPrompt: { prompt: prompt3, frame: frame3 } } },
      }));
      await vi.advanceTimersByTimeAsync(3_100);
      await p2;
      expect(h.sent.some((m) => (m.cmd as { type?: string }).type === "extension_ui_response")).toBe(false);
      expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt?.frame).toBe(frame3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("service tier selection (issue #719)", () => {
  const seedTier = (
    tier: "priority" | "ultrafast" | null,
    enabled: boolean,
    active: boolean,
  ): void => {
    const state = h.stateWithRecord("sess-1");
    state.projects[0]!.sessions[0]!.serviceTier = tier;
    h.useStore.setState({
      state,
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), fastModeEnabled: enabled, fastModeActive: active },
        }),
      },
    });
  };

  it("setFastMode off clears the persisted tier and still sends and patches the disable", async () => {
    seedTier("ultrafast", true, true);
    const promise = h.useStore.getState().setFastMode(h.TAB, false);
    expect(h.mockBackend.setSessionServiceTier).toHaveBeenCalledWith(h.TAB, null);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "set_fast_mode", enabled: false });
    h.respond(h.TAB, h.sent[0]!.cmd, { enabled: false, active: false });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session).toMatchObject({
      fastModeEnabled: false,
      fastModeActive: false,
    });
  });

  it.each([
    { name: "from off", tier: null, enabled: false, active: false },
    { name: "when switching from active priority", tier: "priority", enabled: true, active: true },
    { name: "when retrying declined ultrafast", tier: "ultrafast", enabled: true, active: false },
  ] as const)("setServiceTier ultrafast $name writes the record, prompts directly, and quietly refreshes", async ({ tier, enabled, active }) => {
    seedTier(tier, enabled, active);
    const rpcCommand = vi.spyOn(h.useStore.getState(), "rpcCommand");
    try {
      const promise = h.useStore.getState().setServiceTier(h.TAB, "ultrafast");
      expect(h.mockBackend.setSessionServiceTier).toHaveBeenCalledWith(h.TAB, "ultrafast");
      // The record write must settle before the live tier command is sent.
      expect(h.sent).toHaveLength(0);
      await h.flushMicrotasks();
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/fast ultra" });
      h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
      await h.flushMicrotasks();
      expect(h.sent.map(({ cmd }) => cmd.type)).toEqual(["prompt", "get_state"]);
      expect(rpcCommand).toHaveBeenCalledWith(h.TAB, { type: "get_state" }, { quiet: true });
      h.respond(h.TAB, h.sent[1]!.cmd, { fastModeEnabled: true, fastModeActive: true });
      await promise;
      expect(h.useStore.getState().rpc[h.TAB]!.session).toMatchObject({
        fastModeEnabled: true,
        fastModeActive: true,
      });
    } finally {
      rpcCommand.mockRestore();
    }
  });

  it.each([
    { name: "from off", tier: null, enabled: false },
    { name: "when recovering from declined ultrafast", tier: "ultrafast", enabled: true },
  ] as const)("setServiceTier priority $name writes the record and enables and patches fast mode", async ({ tier, enabled }) => {
    seedTier(tier, enabled, false);
    const promise = h.useStore.getState().setServiceTier(h.TAB, "priority");
    expect(h.mockBackend.setSessionServiceTier).toHaveBeenCalledWith(h.TAB, "priority");
    expect(h.sent).toHaveLength(0);
    await h.flushMicrotasks();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "set_fast_mode", enabled: true });
    h.respond(h.TAB, h.sent[0]!.cmd, { enabled: true, active: true });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session).toMatchObject({
      fastModeEnabled: true,
      fastModeActive: true,
    });
  });

  it("setServiceTier priority while already active writes only the record", async () => {
    seedTier("priority", true, true);
    await h.useStore.getState().setServiceTier(h.TAB, "priority");
    expect(h.mockBackend.setSessionServiceTier).toHaveBeenCalledWith(h.TAB, "priority");
    expect(h.sent).toEqual([]);
  });
});

describe("fast mode (issue #677)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("setFastMode sends set_fast_mode and patches both fields from the response", async () => {
    const promise = h.useStore.getState().setFastMode(h.TAB, true);
    const cmd = h.sent[0]!.cmd;
    expect(cmd).toMatchObject({ type: "set_fast_mode", enabled: true });
    h.respond(h.TAB, cmd, { enabled: true, active: true });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session.fastModeEnabled).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.session.fastModeActive).toBe(true);
  });

  it("a declined enable stores enabled-true-active-false, and a same-value retry still sends", async () => {
    const first = h.useStore.getState().setFastMode(h.TAB, true);
    h.respond(h.TAB, h.sent[0]!.cmd, { enabled: true, active: false });
    await first;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(true);
    expect(session.fastModeActive).toBe(false);
    // The declined retry IS a same-value enable: it must not be skipped.
    const retry = h.useStore.getState().setFastMode(h.TAB, true);
    expect(h.sent.at(-1)!.cmd).toMatchObject({ type: "set_fast_mode", enabled: true });
    h.respond(h.TAB, h.sent.at(-1)!.cmd, { enabled: true, active: true });
    await retry;
    expect(h.useStore.getState().rpc[h.TAB]!.session.fastModeActive).toBe(true);
  });

  it("a Fireworks disable stores the provider-tier active truth alongside enabled-false", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), fastModeEnabled: true, fastModeActive: true },
        }),
      },
    });
    const promise = h.useStore.getState().setFastMode(h.TAB, false);
    h.respond(h.TAB, h.sent[0]!.cmd, { enabled: false, active: true });
    await promise;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(false);
    expect(session.fastModeActive).toBe(true);
  });

  it("an unavailable-model failure records the command and leaves the state untouched", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), fastModeEnabled: false, fastModeActive: false },
        }),
      },
    });
    const promise = h.useStore.getState().setFastMode(h.TAB, true);
    h.respond(
      h.TAB,
      h.sent[0]!.cmd,
      "Fast mode is unavailable for the current model.",
      false,
    );
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({
      command: "set_fast_mode",
      fatal: false,
    });
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(false);
    expect(session.fastModeActive).toBe(false);
  });

  it("typing /fast refreshes state so the chip converges without a frame", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          commands: [{ name: "fast", description: "" }],
        }),
      },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/fast");
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await h.flushMicrotasks();
    const state = h.sent.find((s) => s.cmd.type === "get_state");
    expect(state).toBeDefined();
    h.respond(h.TAB, state!.cmd, { fastModeEnabled: true, fastModeActive: true });
    const stats = h.sent.find((s) => s.cmd.type === "get_session_stats");
    if (stats !== undefined) h.respond(h.TAB, stats.cmd, {});
    await promise;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(true);
    expect(session.fastModeActive).toBe(true);
  });
});

describe("usage limit and state re-reads", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  /** Answers every outstanding command with `data`, so a method promise settles. */
  const settleAll = async (data: unknown = {}): Promise<void> => {
    for (let wave = 0; wave < 3; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, data);
    }
  };

  it("typing /slow refreshes state so the usage-limit chip converges without a frame", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          commands: [{ name: "slow", description: "" }],
        }),
      },
    });
    const promise = h.useStore.getState().runSlashCommand(h.TAB, "/slow");
    h.respond(h.TAB, h.sent[0]!.cmd, { agentInvoked: false });
    await h.flushMicrotasks();
    const state = h.sent.find((s) => s.cmd.type === "get_state");
    expect(state).toBeDefined();
    h.respond(h.TAB, state!.cmd, { usageLimit: { stage: "low_priority", resetsAtSec: 99, allowanceLeftPercent: 10, extraUsage: false } });
    const stats = h.sent.find((s) => s.cmd.type === "get_session_stats");
    if (stats !== undefined) h.respond(h.TAB, stats.cmd, {});
    await promise;
    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.usageLimit).toEqual({
      stage: "low_priority",
      resetsAtSec: 99,
      allowanceLeftPercent: 10,
      extraUsage: false,
    });
  });

  it("setModel re-reads get_state so fastMode fields and the runtime converge", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState() },
    });
    const model = { id: "gpt-5.2", name: "GPT", provider: "openai" };
    const promise = h.useStore.getState().setModel(h.TAB, model);
    for (let wave = 0; wave < 3; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) {
        h.respond(tabId, cmd, cmd.type === "get_state"
          ? { fastModeEnabled: true, fastModeActive: true }
          : model);
      }
    }
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session.fastModeEnabled).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.session.fastModeActive).toBe(true);
  });

  it("a full get_state without a usageLimit key clears the seeded stage", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          session: {
            ...emptySessionRuntime(),
            usageLimit: { stage: "low_priority", resetsAtSec: null, allowanceLeftPercent: 10, extraUsage: false },
          },
        }),
      },
    });
    const promise = h.useStore.getState().refreshState(h.TAB);
    await settleAll({});
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session.usageLimit).toBeNull();
  });

  it("a full get_state with the key keeps the reported stage", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          session: {
            ...emptySessionRuntime(),
            usageLimit: { stage: "low_priority", resetsAtSec: null, allowanceLeftPercent: 10, extraUsage: false },
          },
        }),
      },
    });
    const promise = h.useStore.getState().refreshState(h.TAB);
    await settleAll({ usageLimit: { stage: "wrap_up", resetsAtSec: 99, extraUsage: false } });
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.session.usageLimit).toEqual({
      stage: "wrap_up",
      resetsAtSec: 99,
      allowanceLeftPercent: null,
      extraUsage: false,
    });
  });
});

describe("runShellCommand (issue #678)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("sends the bash frame and settles the shell row done from the response", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hello");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "bash", command: "echo hello" });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      command: "echo hello",
      status: "running",
    });
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output: "hello\n", cancelled: false });
    await promise;
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "done",
      output: "hello\n",
      exitCode: 0,
    });
  });

  // Issue #1200: `!!` maps to omp's bash excludeFromContext, sent only on the
  // ready frame's exact capability; without it the run is refused with a
  // notice instead of silently sharing the output.
  it("sends excludeFromContext only when the process advertised the capability", async () => {
    createMachinery(h.useStore.setState, h.useStore.getState, h.useStore).runtime(h.TAB)
      .supportsBashExcludeFromContext = true;
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hi", { excludeFromContext: true });
    expect(h.sent[0]!.cmd).toMatchObject({ type: "bash", command: "echo hi", excludeFromContext: true });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      command: "echo hi",
      shared: false,
    });
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output: "hi\n" });
    await promise;
  });

  it("refuses an excluded run with a notice when the capability is absent", async () => {
    const appendNotice = vi.fn();
    h.useStore.setState({ appendNotice });
    await h.useStore.getState().runShellCommand(h.TAB, "echo hi", { excludeFromContext: true });
    expect(appendNotice).toHaveBeenCalledWith(h.TAB, expect.stringContaining("!!"), "warn");
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).not.toMatchObject({ kind: "shell" });
  });

  it("never attaches excludeFromContext to a plain shared run", async () => {
    createMachinery(h.useStore.setState, h.useStore.getState, h.useStore).runtime(h.TAB)
      .supportsBashExcludeFromContext = true;
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hi");
    expect(h.sent[0]!.cmd).toMatchObject({ type: "bash", command: "echo hi" });
    expect(h.sent[0]!.cmd.excludeFromContext).toBeUndefined();
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output: "hi\n" });
    await promise;
  });

  it("settles done with the failing exit code — the command ran", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "false");
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 3, output: "" });
    await promise;
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "done",
      exitCode: 3,
    });
  });

  it("settles cancelled from a cancelled response, without an exit code", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "sleep 45");
    h.respond(h.TAB, h.sent[0]!.cmd, {
      cancelled: true,
      output: "[Command cancelled]\n",
    });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row).toMatchObject({ kind: "shell", status: "cancelled" });
    expect(row.exitCode).toBeUndefined();
  });

  it("settles failed with omp's error text and paints no session banner", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hi");
    h.respond(h.TAB, h.sent[0]!.cmd, "bash failed", false);
    await promise;
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "failed",
      error: "bash failed",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
  });

  // Issue #1205: omp ≥18.21 reports BashResult.fork when the command overlapped
  // another on the session shell and ran in a fork of it; the row carries it.
  it("carries the fork outcome onto the row", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "export X=1");
    h.respond(h.TAB, h.sent[0]!.cmd, {
      exitCode: 0,
      output: "",
      fork: { carried: false, jobs: false },
    });
    await promise;
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "done",
      fork: { carried: false, jobs: false },
    });
  });

  it("carries the fork outcome even on an oversized output trimmed by the local cap", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "big-output");
    h.respond(h.TAB, h.sent[0]!.cmd, {
      exitCode: 0,
      output: "x".repeat(70 * 1024),
      fork: { carried: true, jobs: true },
    });
    await promise;
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "done",
      fork: { carried: true, jobs: true },
    });
  });

  it("leaves the row without a fork when the response has none (older omp)", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hi");
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output: "hi\n" });
    await promise;
    await h.flushMicrotasks();
    const last = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    expect(last).toMatchObject({ kind: "shell", status: "done" });
    if (last.kind === "shell") expect(last.fork).toBeUndefined();
    else expect.fail("expected a shell row");
  });

  it("discloses the local cap and applies it identically on history backfill", async () => {
    const output = "x".repeat(70 * 1024);
    const promise = h.useStore.getState().runShellCommand(h.TAB, "seq 1 100000");
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row).toMatchObject({
      status: "done",
      output: output.slice(0, 64 * 1024),
      localDroppedChars: 6 * 1024,
      truncated: false,
    });
    expect(row.truncation).toBeUndefined();
    const history = historyToItems([{ role: "bashExecution", command: row.command, exitCode: 0, output }])[0];
    expect(history).toMatchObject({ output: row.output, localDroppedChars: row.localDroppedChars });
  });

  it("preserves all six RPC provenance fields and omp's entire head/tail preview", async () => {
    const output = `${"head\n".repeat(14 * 1024)}[…100ln elided…]\ntail-marker`;
    const truncation = {
      elidedBytes: 123456,
      elidedLines: 100,
      columnDroppedBytes: 4096,
      columnTruncatedLines: 3,
      columnTruncatedRange: { first: 2, last: 11 },
      columnMax: 1024,
    };
    const promise = h.useStore.getState().runShellCommand(h.TAB, "verbose-command");
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output, truncated: true, ...truncation });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row).toMatchObject({ status: "done", output, truncated: true, truncation });
    expect(row.localDroppedChars).toBeUndefined();
    const history = historyToItems([{ role: "bashExecution", command: row.command, exitCode: 0, output, truncated: true, ...truncation }])[0];
    expect(history).toMatchObject({ output: row.output, truncation: row.truncation });
  });

  it("settles column-only cuts even when omp's overall truncated flag is false", async () => {
    const output = "x".repeat(70 * 1024);
    const promise = h.useStore.getState().runShellCommand(h.TAB, "wide-lines");
    h.respond(h.TAB, h.sent[0]!.cmd, {
      output, truncated: false, columnDroppedBytes: 2048, columnTruncatedLines: 2, columnMax: 1024,
    });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row).toMatchObject({ output, truncated: false, truncation: { columnDroppedBytes: 2048, columnTruncatedLines: 2, columnMax: 1024 } });
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("keeps old truncated responses intact without inventing new provenance", async () => {
    const output = `${"x".repeat(70 * 1024)}tail-marker`;
    const promise = h.useStore.getState().runShellCommand(h.TAB, "old-omp-command");
    h.respond(h.TAB, h.sent[0]!.cmd, { output, truncated: true });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row.output).toBe(output);
    expect(row.truncation).toBeUndefined();
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("matches real persisted metadata for the provenance upstream retains", async () => {
    const output = `${"head\n".repeat(14 * 1024)}[…100ln elided…]\ntail-marker`;
    const truncation = {
      elidedBytes: 123456, elidedLines: 100,
      columnMax: 1024, columnTruncatedRange: { first: 2, last: 11 },
    };
    const promise = h.useStore.getState().runShellCommand(h.TAB, "verbose-command");
    h.respond(h.TAB, h.sent[0]!.cmd, { output, truncated: true, ...truncation });
    await promise;
    await h.flushMicrotasks();
    const live = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (live.kind !== "shell") throw new Error("expected a shell item");
    const history = historyToItems([{
      role: "bashExecution", output, truncated: true,
      meta: {
        truncation: { direction: "middle", elidedBytes: 123456, elidedLines: 100 },
        limits: { columnTruncated: { maxColumn: 1024, unit: "bytes", lines: { first: 2, last: 11 } } },
      },
    }])[0];
    if (history?.kind !== "shell") throw new Error("expected a shell item");
    expect(history.truncation).toEqual(live.truncation);
    expect(history.truncation).toEqual(truncation);
    expect(history.output).toBe(live.output);
    expect(history.localDroppedChars).toBeUndefined();
    expect(live.localDroppedChars).toBeUndefined();
  });

  it.each([
    { elidedBytes: "123", columnTruncatedRange: [2, 11] },
    { elidedBytes: 0, elidedLines: 0, columnDroppedBytes: 0, columnTruncatedLines: 0, columnMax: 0 },
  ])("does not decorate malformed or zero-only response provenance", async (fields) => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hello");
    h.respond(h.TAB, h.sent[0]!.cmd, { output: "hello\n", exitCode: 0, ...fields });
    await promise;
    await h.flushMicrotasks();
    const row = h.useStore.getState().rpc[h.TAB]!.items.at(-1)!;
    if (row.kind !== "shell") throw new Error("expected a shell item");
    expect(row.output).toBe("hello\n");
    expect(row.truncation).toBeUndefined();
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("never titles the session and stays quiet on busy", async () => {
    const promise = h.useStore.getState().runShellCommand(h.TAB, "echo hi");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeFalsy();
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBeFalsy();
    h.respond(h.TAB, h.sent[0]!.cmd, { exitCode: 0, output: "hi\n" });
    await promise;
    await h.flushMicrotasks();
  });

  it("abortShellCommands sends abort_bash", async () => {
    const promise = h.useStore.getState().abortShellCommands(h.TAB);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "abort_bash" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
  });

  it("sends nothing when the tab cannot take commands", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "starting" }) } });
    await h.useStore.getState().runShellCommand(h.TAB, "echo hi");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
  });
});

describe("shareSession (issue #679)", () => {
  /** The per-install first-share privacy flag, seen. */
  const seenPrivacy = (): void => {
    h.storageMap["omp-ui.sharePrivacySeen"] = "1";
  };

  beforeEach(() => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1"),
      rpc: { [h.TAB]: rpcTabState() },
    });
    h.sent.length = 0;
  });

  it("forwards /share through the slash-command chain when advertised and seen", async () => {
    seenPrivacy();
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ commands: [{ name: "share", description: "" }] }) },
    });
    const promise = h.useStore.getState().shareSession(h.TAB);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/share" });
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "command",
      name: "share",
      status: "running",
    });
    expect(h.useStore.getState().shareConfirmTab).toBeNull();
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
  });

  it("matches the share command by alias", async () => {
    seenPrivacy();
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          commands: [{ name: "share-session", aliases: ["share"], description: "" }],
        }),
      },
    });
    const promise = h.useStore.getState().shareSession(h.TAB);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "prompt", message: "/share" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
  });

  it("leaves a notice and sends nothing when the command is not advertised", async () => {
    seenPrivacy();
    await h.useStore.getState().shareSession(h.TAB);
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.items[0]).toMatchObject({
      kind: "notice",
      level: "info",
      text: "this omp session does not offer /share — update omp to publish the share command",
    });
  });

  it("opens the first-share dialog and sends nothing while the flag is unseen", async () => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ commands: [{ name: "share", description: "" }] }) },
    });
    await h.useStore.getState().shareSession(h.TAB);
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().shareConfirmTab).toBe(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
  });

  it("confirmSharePrivacy writes the flag, clears the slot, and forwards once", async () => {
    h.useStore.setState({
      shareConfirmTab: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ commands: [{ name: "share", description: "" }] }) },
    });
    const promise = h.useStore.getState().confirmSharePrivacy(h.TAB);
    expect(h.useStore.getState().shareConfirmTab).toBeNull();
    expect(h.storageMap["omp-ui.sharePrivacySeen"]).toBe("1");
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(1);
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await promise;
    // A later share skips the dialog: the flag persisted.
    const later = h.useStore.getState().shareSession(h.TAB);
    h.respond(h.TAB, h.sent.at(-1)!.cmd, { agentInvoked: false });
    await later;
    expect(h.useStore.getState().shareConfirmTab).toBeNull();
  });

  it("cancelSharePrivacy closes without forwarding or persisting", async () => {
    h.useStore.setState({ shareConfirmTab: h.TAB });
    h.useStore.getState().cancelSharePrivacy();
    expect(h.useStore.getState().shareConfirmTab).toBeNull();
    expect(h.sent).toHaveLength(0);
    expect(h.storageMap["omp-ui.sharePrivacySeen"]).toBeUndefined();
  });
});

describe("anonymizeSession (issue #834)", () => {
  /** Installed binary at the given version (null: unknown). */
  const installed = (version: string | null): void => {
    h.useStore.setState({ ompUpdate: { ...h.idleOmpUpdate, installedVersion: version } });
  };

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("sends nothing below the version floor", async () => {
    installed("18.8.7");
    await h.useStore.getState().anonymizeSession(h.TAB);
    expect(h.mockBackend.anonymizeSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
  });

  it("sends nothing when the installed version is unknown", async () => {
    await h.useStore.getState().anonymizeSession(h.TAB);
    expect(h.mockBackend.anonymizeSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
  });

  it("pushes the output folder as notice data at or above the floor", async () => {
    installed("18.8.9");
    h.mockBackend.anonymizeSession.mockResolvedValueOnce({
      ok: true,
      path: "/s/abc/anon",
      message: null,
    });
    await h.useStore.getState().anonymizeSession(h.TAB);
    expect(h.mockBackend.anonymizeSession).toHaveBeenCalledWith(h.TAB);
    // The path rides as data so the view offers open/reveal (issue #84).
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "notice",
      level: "info",
      path: "/s/abc/anon",
    });
  });

  it("leaves a warn notice carrying the failure message", async () => {
    installed("18.8.9");
    h.mockBackend.anonymizeSession.mockResolvedValueOnce({
      ok: false,
      path: null,
      message: "session file not found",
    });
    await h.useStore.getState().anonymizeSession(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]!.items.at(-1)).toMatchObject({
      kind: "notice",
      level: "warn",
      text: "anonymize failed: session file not found",
    });
  });
});

describe("word prediction (issue #715)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  /** The predict_word frames the bus has sent so far. */
  const predictFrames = (): Array<Record<string, unknown>> =>
    h.sent.filter((s) => s.cmd.type === "predict_word").map((s) => s.cmd);

  it("sends text and cursor, stays off busy, and resolves omp's suffix", async () => {
    const promise = h.useStore.getState().predictWord(h.TAB, "the featu", 9);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "predict_word", text: "the featu", cursor: 9 });
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
    h.respond(h.TAB, h.sent[0]!.cmd, { suffix: "res" });
    await expect(promise).resolves.toBe("res");
    expect(h.useStore.getState().rpc[h.TAB]!.busy).toBe(false);
  });

  it.each([null, ""])("resolves null when omp's suffix is %j", async (suffix) => {
    const promise = h.useStore.getState().predictWord(h.TAB, "the featu", 9);
    h.respond(h.TAB, h.sent[0]!.cmd, { suffix });
    await expect(promise).resolves.toBeNull();
  });

  it("an old omp's unknown-command answer silences prediction until a new process boots", async () => {
    // A dedicated tab id: rpcBooting short-circuits a second boot of one id.
    const tab = `${h.TAB}-predict-reboot`;
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({ state: h.backendState, rpc: { [tab]: rpcTabState() } });

    const first = h.useStore.getState().predictWord(tab, "the featu", 9);
    h.respond(tab, h.sent[0]!.cmd, "Unknown command: predict_word", false);
    await expect(first).resolves.toBeNull();
    h.sent.length = 0;

    await expect(h.useStore.getState().predictWord(tab, "the featu", 9)).resolves.toBeNull();
    h.useStore.getState().sendWordPredictionFeedback(tab, {
      text: "the featu",
      cursor: 9,
      suggestion: "res",
      accepted: true,
    });
    expect(h.sent).toHaveLength(0);

    // A replaced process announces itself with ready; boot it to completion.
    h.useStore.getState().handleRpcFrame(tab, { type: "ready", maxFrameBytes: 1048576 });
    for (let wave = 0; wave < 6; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    }
    expect(h.useStore.getState().rpc[tab]!.status).toBe("ready");

    const probe = h.useStore.getState().predictWord(tab, "the featu", 9);
    expect(predictFrames()).toEqual([
      expect.objectContaining({ type: "predict_word", text: "the featu", cursor: 9 }),
    ]);
    h.respond(tab, predictFrames()[0]!, { suffix: "res" });
    await expect(probe).resolves.toBe("res");
  });

  it("any other failure backs off for 30 s without a transcript row or banner", async () => {
    vi.useFakeTimers();
    try {
      const first = h.useStore.getState().predictWord(h.TAB, "the featu", 9);
      h.respond(h.TAB, h.sent[0]!.cmd, "predict daemon unavailable", false);
      await expect(first).resolves.toBeNull();
      h.sent.length = 0;

      await vi.advanceTimersByTimeAsync(29_999);
      await expect(h.useStore.getState().predictWord(h.TAB, "the featu", 9)).resolves.toBeNull();
      expect(h.sent).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);
      const retry = h.useStore.getState().predictWord(h.TAB, "the featu", 9);
      expect(predictFrames()).toHaveLength(1);
      h.respond(h.TAB, predictFrames()[0]!, { suffix: "res" });
      await expect(retry).resolves.toBe("res");

      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.items).toHaveLength(0);
      expect(tab.failure).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sendWordPredictionFeedback sends exactly the id-less feedback frame", () => {
    h.useStore.getState().sendWordPredictionFeedback(h.TAB, {
      text: "the featu",
      cursor: 9,
      suggestion: "res",
      accepted: false,
    });
    expect(h.sent).toEqual([
      {
        tabId: h.TAB,
        cmd: {
          type: "predict_word_feedback",
          text: "the featu",
          cursor: 9,
          suggestion: "res",
          accepted: false,
        },
      },
    ]);
  });

  it("sendWordPredictionFeedback sends nothing while the tab is starting", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "starting" }) } });
    h.useStore.getState().sendWordPredictionFeedback(h.TAB, {
      text: "the featu",
      cursor: 9,
      suggestion: "res",
      accepted: true,
    });
    expect(h.sent).toHaveLength(0);
  });
});

describe("live voice actions (issue #778)", () => {
  // The harness's fake peer factory stands in for WebRTC, so this client can
  // carry a call (#968) unless a test restores the browser peer.
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState, activeTabId: h.TAB, rpc: { [h.TAB]: rpcTabState() } });
    h.sent.length = 0;
  });

  /** The capabilities snapshot seed the version gate reads. */
  const withVersion = (ompVersion: string | null): void => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion } as unknown as CapabilitySnapshot,
        }),
      },
    });
  };

  const live = () => h.useStore.getState().rpc[h.TAB]?.live ?? null;

  it("start sends live_start and patches a connecting snapshot", async () => {
    withVersion("18.14.0");
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "live_connect" });
    expect(h.sent[1]!.cmd).toMatchObject({ type: "live_mute", muted: true });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await starting;
    expect(live()).toMatchObject({ phase: "connecting", ended: false, error: null });
  });

  // ADR-0070: the microphone is closed from the first frame of every call,
  // whether it is a fresh start or a wake after a park.
  it("every live_start is followed by live_mute {muted:true} before its ack", async () => {
    withVersion("18.14.0");
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    expect(h.sent.map(({ cmd }) => cmd)).toEqual([
      expect.objectContaining({ type: "live_connect" }),
      expect.objectContaining({ type: "live_mute", muted: true }),
    ]);
    for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
    await starting;
    const parking = h.useStore.getState().parkLiveVoice(h.TAB);
    for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
    await parking;
    expect(h.useStore.getState().liveVoice[h.TAB]).toMatchObject({ armed: true, parked: true });
    const waking = h.useStore.getState().switchLiveVoice(h.TAB, { mode: "wake" });
    await h.flushMicrotasks();
    expect(h.sent.map(({ cmd }) => cmd)).toEqual([
      expect.objectContaining({ type: "live_connect" }),
      expect.objectContaining({ type: "live_mute", muted: true }),
    ]);
    for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
    await waking;
    expect(h.useStore.getState().liveVoice[h.TAB]).toEqual({
      armed: true,
      parked: false,
      pending: false,
      talking: false,
    });
  });

  it.each([undefined, { instructions: "Diagnostic voice instructions" }])(
    "an unviewed no-gate start never opens a call (options: %j)",
    async (opts) => {
      withVersion("18.14.0");
      h.useStore.setState({ activeTabId: "another-tab" });
      await h.useStore.getState().startLiveVoice(h.TAB, opts);
      expect(h.sent).toEqual([]);
      expect(live()).toBeNull();
      expect(h.useStore.getState().liveVoice[h.TAB]).toBeUndefined();
    },
  );

  it.each([undefined, { instructions: "Diagnostic voice instructions" }])(
    "leaving during an initial no-gate start closes its late call without arming intent (options: %j)",
    async (opts) => {
      withVersion("18.14.0");
      const starting = h.useStore.getState().startLiveVoice(h.TAB, opts);
      await h.flushMicrotasks();
      expect(h.sent.map(({ cmd }) => cmd.type)).toEqual(["live_connect", "live_mute"]);
      h.useStore.getState().reportLiveLevels(h.TAB, 0.2, 0);
      h.useStore.setState({ activeTabId: "another-tab" });
      h.respond(h.TAB, h.sent[0]!.cmd, {});
      await starting;
      expect(h.sent.map(({ cmd }) => cmd.type)).toEqual(["live_connect", "live_mute", "live_stop"]);
      expect(peekTabRuntime(h.TAB)?.liveVoiceOwner).not.toBe(true);
      expect(peekTabRuntime(h.TAB)?.liveArmed).not.toBe(true);
      expect(peekTabRuntime(h.TAB)?.livePendingIncluded).toBeUndefined();
      expect(h.useStore.getState().liveVoice[h.TAB]).toBeUndefined();
      h.respond(h.TAB, h.sent[2]!.cmd, {});
      await h.flushMicrotasks();
      expect(live()?.ended).toBe(true);
      expect(h.sent.filter(({ cmd }) => cmd.type === "live_connect")).toHaveLength(1);
    },
  );

  it.each([undefined, { instructions: "Diagnostic voice instructions" }])(
    "leaving while a no-gate start awaits an existing stop prevents dispatch (options: %j)",
    async (opts) => {
      withVersion("18.14.0");
      const initial = h.useStore.getState().startLiveVoice(h.TAB);
      await h.flushMicrotasks();
      h.respond(h.TAB, h.sent[0]!.cmd, {});
      await initial;
      const parking = h.useStore.getState().parkLiveVoice(h.TAB);
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
      const starting = h.useStore.getState().startLiveVoice(h.TAB, opts);
      await h.flushMicrotasks();
      h.useStore.setState({ activeTabId: "another-tab" });
      h.respond(h.TAB, h.sent[2]!.cmd, {});
      await parking;
      await starting;
      expect(h.sent.map(({ cmd }) => cmd.type)).toEqual(["live_connect", "live_mute", "live_stop"]);
      expect(live()?.ended).toBe(true);
      expect(h.useStore.getState().liveVoice[h.TAB]).toMatchObject({ armed: true, parked: true });
    },
  );

  it("diagnostic instructions remain exact and never claim pending feedback", async () => {
    withVersion("18.14.0");
    const machinery = createMachinery(h.useStore.setState, h.useStore.getState, h.useStore);
    const runtime = machinery.runtime(h.TAB);
    runtime.livePendingFeedback.push("Retain this undelivered answer");
    const starting = h.useStore.getState().startLiveVoice(h.TAB, { instructions: "Diagnostic only" });
    await h.flushMicrotasks();
    expect(h.sent[0]!.cmd.instructions).toBe("Diagnostic only");
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await starting;
    expect(runtime.livePendingIncluded).toBe(0);
    expect(runtime.livePendingFeedback).toEqual(["Retain this undelivered answer"]);
    expect(runtime.liveReviewAppliedSourceKey).toBeNull();
  });

  it("a start acknowledgement preserves early phase, levels and speech from the new connection", async () => {
    withVersion("18.14.0");
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({
      capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
      live: { phase: "listening", levels: null, ended: true, error: null, connectionId: "old",
        turns: [{ role: "assistant", turn: 1, text: "Old connection", final: true }] },
    }) } });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    h.useStore.getState().reportLiveLevels(h.TAB, 0.1, 0.4);
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 1, text: "Current overview", final: true,
    });
    h.respond(h.TAB, h.sent.find(({ cmd }) => cmd.type === "live_connect")!.cmd, {});
    await starting;
    expect(live()).toMatchObject({ phase: "listening", ended: false,
      levels: { input: 0.1, output: 0.4 },
      turns: [{ role: "assistant", turn: 1, text: "Current overview", final: true }],
    });
    expect(live()?.connectionId).not.toBe("old");
    expect(live()?.connectionId).not.toBeNull();
  });

  it("start no-ops when a live session is running", async () => {
    withVersion("18.14.0");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: null },
        }),
      },
    });
    await h.useStore.getState().startLiveVoice(h.TAB);
    expect(h.sent).toEqual([]);
  });

  it("start below the version floor sends nothing", async () => {
    withVersion("18.5.0");
    await h.useStore.getState().startLiveVoice(h.TAB);
    expect(h.sent).toEqual([]);
    expect(live()).toBeNull();
  });

  it("a failed quiet start lands the error strip text", async () => {
    withVersion("18.14.0");
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent[0]!.cmd, "no audio input device", false);
    await starting;
    expect(live()).toMatchObject({ error: "the live voice command could not be sent" });
  });

  it("stop sends live_stop and marks the snapshot ended", async () => {
    withVersion("18.14.0");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: null },
        }),
      },
    });
    const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.cmd).toMatchObject({ type: "live_stop" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await stopping;
    expect(live()).toMatchObject({ phase: "listening", ended: true });
  });

  // #811: the start's command carries the built instructions, and an
  // explicit stop clears the park/resume state it owns.
  it("a successful start arms the intent and sidebar badge", async () => {
    withVersion("18.14.0");
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    expect(h.sent[0]!.cmd.type).toBe("live_connect");
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await starting;
    // The ack arms the intent and the badge mirror.
    expect(h.useStore.getState().liveVoice[h.TAB]).toEqual({
      armed: true,
      parked: false,
      pending: false,
      talking: false,
    });
  });

  it("stop clears the armed intent and recap", async () => {
    withVersion("18.14.0");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: null },
        }),
      },
      liveVoice: { [h.TAB]: { armed: true, parked: false, pending: true, talking: false } },
    });
    const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await stopping;
    expect(h.useStore.getState().liveVoice[h.TAB]).toBeUndefined();
  });

  it("stop no-ops on an idle or already-ended session", async () => {
    withVersion("18.14.0");
    await h.useStore.getState().stopLiveVoice(h.TAB);
    expect(h.sent).toEqual([]);
  });

  describe("setLiveTalking (ADR-0070)", () => {
    /** Opens an owned call and answers its start and pre-mute. */
    const openCall = async (): Promise<void> => {
      withVersion("18.14.0");
      const starting = h.useStore.getState().startLiveVoice(h.TAB);
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
      await starting;
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "muted" });
    };
    const muteFrames = () => h.sent.filter(({ cmd }) => cmd.type === "live_mute").map(({ cmd }) => cmd.muted);
    const badge = () => h.useStore.getState().liveVoice[h.TAB];
    /** Presses talk and acknowledges its unmute. */
    const press = async (): Promise<void> => {
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
      await pressing;
    };

    it("a press sends live_mute {muted:false} and shows the held state", async () => {
      await openCall();
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      expect(h.sent.map(({ cmd }) => cmd)).toEqual([expect.objectContaining({ type: "live_mute", muted: false })]);
      expect(badge()?.talking).toBe(true);
      h.respond(h.TAB, h.sent[0]!.cmd, {});
      await pressing;
      expect(badge()?.talking).toBe(true);
      expect(live()?.error).toBeNull();
    });

    it("a release sends live_mute {muted:true} only after the release tail", async () => {
      vi.useFakeTimers();
      try {
        await openCall();
        await press();
        await h.useStore.getState().setLiveTalking(h.TAB, false);
        expect(badge()?.talking).toBe(false);
        expect(muteFrames()).toEqual([]);
        vi.advanceTimersByTime(LIVE_TALK_RELEASE_TAIL_MS - 1);
        expect(muteFrames()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(muteFrames()).toEqual([true]);
        for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
        await h.flushMicrotasks();
        expect(live()?.error).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a press inside the release tail cancels it and sends nothing", async () => {
      vi.useFakeTimers();
      try {
        await openCall();
        await press();
        await h.useStore.getState().setLiveTalking(h.TAB, false);
        vi.advanceTimersByTime(LIVE_TALK_RELEASE_TAIL_MS - 1);
        await h.useStore.getState().setLiveTalking(h.TAB, true);
        expect(badge()?.talking).toBe(true);
        vi.advanceTimersByTime(LIVE_TALK_RELEASE_TAIL_MS * 2);
        expect(muteFrames()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a press from a non-owner or with no open call sends nothing", async () => {
      withVersion("18.14.0");
      const rt = createMachinery(h.useStore.setState, h.useStore.getState, h.useStore).runtime(h.TAB);
      rt.liveVoiceOwner = true;
      rt.liveArmed = true;
      await h.useStore.getState().setLiveTalking(h.TAB, true);
      expect(h.sent).toEqual([]);
      expect(rt.liveTalking).not.toBe(true);

      await openCall();
      peekTabRuntime(h.TAB)!.liveVoiceOwner = false;
      await h.useStore.getState().setLiveTalking(h.TAB, true);
      expect(h.sent).toEqual([]);
      expect(peekTabRuntime(h.TAB)?.liveTalking).not.toBe(true);
      expect(badge()?.talking).toBe(false);
    });

    it("a failed open clears the held state and shows the send failure", async () => {
      await openCall();
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      expect(badge()?.talking).toBe(true);
      h.respond(h.TAB, h.sent[0]!.cmd, "temporary command failure", false);
      await pressing;
      expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(false);
      expect(badge()?.talking).toBe(false);
      expect(live()?.error).toBe("the live voice command could not be sent");
    });

    it("buffers long turns via STT when voiceInputEnabled, keeps WebRTC mic muted, submits RPC prompt + developer copy, and speaks final answer on agent_end (ADR-0109)", async () => {
      let eventsRef: SttCaptureEvents | null = null;
      const finishGate = Promise.withResolvers<string>();
      setSttCaptureFactoryForTests(async (events) => {
        eventsRef = events;
        return {
          finish: () => finishGate.promise,
          cancel: () => undefined,
        };
      });
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        await openCall();
        await h.useStore.getState().setLiveTalking(h.TAB, true);
        expect(muteFrames()).toEqual([]);
        expect(badge()?.talking).toBe(true);

        eventsRef!.onPhrase("Refactor the retry loop");
        expect(live()?.turns).toContainEqual({
          role: "user",
          turn: 1,
          text: "Refactor the retry loop",
          final: false,
        });

        const releasing = h.useStore.getState().setLiveTalking(h.TAB, false);
        expect(badge()?.transcribing).toBe(true);
        finishGate.resolve("Refactor the retry loop and add tests.");
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.filter(({ cmd }) => cmd.type === "prompt")) {
          h.respond(h.TAB, cmd, {});
        }
        await releasing;
        expect(badge()?.transcribing).toBeUndefined();
        expect(h.sent.some(({ cmd }) => cmd.type === "prompt" && cmd.message === "Refactor the retry loop and add tests.")).toBe(true);
        expect(live()?.turns).toContainEqual({
          role: "user",
          turn: 1,
          text: "Refactor the retry loop and add tests.",
          final: true,
        });
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });

    it("cancels buffered capture on cancelLiveTalking without sending a prompt (ADR-0109)", async () => {
      let cancelled = false;
      let eventsRef: SttCaptureEvents | null = null;
      setSttCaptureFactoryForTests(async (events) => {
        eventsRef = events;
        return {
          finish: async () => "should not commit",
          cancel: () => { cancelled = true; },
        };
      });
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        await openCall();
        await h.useStore.getState().setLiveTalkLocked(h.TAB, true);
        expect(badge()?.talkLocked).toBe(true);
        eventsRef!.onPhrase("Half a thought");
        h.useStore.getState().cancelLiveTalking(h.TAB);
        expect(cancelled).toBe(true);
        expect(badge()?.talking).toBe(false);
        expect(badge()?.talkLocked).toBeUndefined();
        expect(live()?.turns.filter((t) => t.role === "user")).toEqual([]);
        expect(h.sent.some(({ cmd }) => cmd.type === "prompt")).toBe(false);
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });

    it("flags turnSplit when a final user live_transcript arrives while holding raw WebRTC talk (ADR-0109)", async () => {
      await openCall();
      await press();
      expect(badge()?.turnSplit).toBeUndefined();
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "live_transcript",
        role: "user",
        turn: 1,
        text: "First half",
        final: true,
      });
      expect(badge()?.turnSplit).toBe(true);
    });

    it("cancels buffered capture mic and clears all ADR-0109 runtime flags on stopLiveVoice and parkLiveVoice", async () => {
      let cancelCount = 0;
      setSttCaptureFactoryForTests(async () => ({
        finish: async () => "never",
        cancel: () => { cancelCount += 1; },
      }));
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        // 1. parkLiveVoice cancels active buffered capture & clears lock/preview without leaking mic
        await openCall();
        await h.useStore.getState().setLiveTalkLocked(h.TAB, true);
        expect(h.livePeers.at(-1)!.speakerPaused).toBe(true);
        const parking = h.useStore.getState().parkLiveVoice(h.TAB);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
        await parking;
        expect(cancelCount).toBe(1);
        expect(peekTabRuntime(h.TAB)?.liveBufferedCapture).toBeUndefined();
        expect(peekTabRuntime(h.TAB)?.liveTalkLocked).toBe(false);
        expect(peekTabRuntime(h.TAB)?.liveBufferedTranscribing).toBe(false);
        expect(peekTabRuntime(h.TAB)?.liveTurnSplit).toBe(false);
        expect(badge()?.talkLocked).toBeUndefined();

        // 2. stopLiveVoice cancels active buffered capture & clears every ADR-0109 field
        const resuming = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
        await resuming;
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "muted" });
        await h.useStore.getState().setLiveTalkLocked(h.TAB, true);
        peekTabRuntime(h.TAB)!.liveBufferedRpcTurnSeen = true;
        peekTabRuntime(h.TAB)!.liveTurnSplit = true;
        const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
        await stopping;
        expect(cancelCount).toBe(2);
        expect(peekTabRuntime(h.TAB)?.liveBufferedCapture).toBeUndefined();
        expect(peekTabRuntime(h.TAB)?.liveTalkLocked).toBe(false);
        expect(peekTabRuntime(h.TAB)?.liveBufferedTranscribing).toBe(false);
        expect(peekTabRuntime(h.TAB)?.liveBufferedRpcTurnSeen).toBe(false);
        expect(peekTabRuntime(h.TAB)?.liveTurnSplit).toBe(false);
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });

    it("folds a committed buffered turn into liveRecap exactly once on park (no duplicate recap entry)", async () => {
      setSttCaptureFactoryForTests(async () => ({
        finish: async () => "Summarize the diff.",
        cancel: () => undefined,
      }));
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        await openCall();
        await h.useStore.getState().setLiveTalking(h.TAB, true);
        const releasing = h.useStore.getState().setLiveTalking(h.TAB, false);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.filter(({ cmd }) => cmd.type === "prompt")) {
          h.respond(h.TAB, cmd, {});
        }
        await releasing;
        expect(peekTabRuntime(h.TAB)?.liveRecap).toEqual([]);

        const parking = h.useStore.getState().parkLiveVoice(h.TAB);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
        await parking;
        expect(peekTabRuntime(h.TAB)?.liveRecap).toEqual([
          { role: "user", turn: 1, text: "Summarize the diff.", final: true },
        ]);
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });

    it("pauses local speaker playback during buffered capture (ADR-0087 half-duplex) and resumes on finish or cancel", async () => {
      const finishGate = Promise.withResolvers<string>();
      setSttCaptureFactoryForTests(async () => ({
        finish: () => finishGate.promise,
        cancel: () => undefined,
      }));
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        await openCall();
        const peer = h.livePeers.at(-1)!;
        expect(peer.speakerPaused).toBe(false);

        await h.useStore.getState().setLiveTalking(h.TAB, true);
        expect(peer.micEnabled).toBe(false);
        expect(peer.speakerPaused).toBe(true);

        const releasing = h.useStore.getState().setLiveTalking(h.TAB, false);
        expect(peer.speakerPaused).toBe(false);
        finishGate.resolve("");
        await releasing;

        await h.useStore.getState().setLiveTalkLocked(h.TAB, true);
        expect(peer.speakerPaused).toBe(true);
        h.useStore.getState().cancelLiveTalking(h.TAB);
        expect(peer.speakerPaused).toBe(false);
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });

    it("clears liveBufferedRpcTurnSeen if sendPrompt fails so a later turn does not trigger an unexpected readout", async () => {
      setSttCaptureFactoryForTests(async () => ({
        finish: async () => "Run the benchmark.",
        cancel: () => undefined,
      }));
      try {
        h.useStore.setState({
          state: { ...h.useStore.getState().state!, voiceInputEnabled: true },
        });
        await openCall();
        await h.useStore.getState().setLiveTalking(h.TAB, true);
        const releasing = h.useStore.getState().setLiveTalking(h.TAB, false);
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.filter(({ cmd }) => cmd.type === "prompt")) {
          h.respond(h.TAB, cmd, "prompt rejected", false);
        }
        await releasing;
        expect(peekTabRuntime(h.TAB)?.liveBufferedRpcTurnSeen).toBe(false);
      } finally {
        setSttCaptureFactoryForTests(null);
      }
    });
  });

  it("clearLiveError keeps a running session but clears a dead one", async () => {
    withVersion("18.14.0");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "working", levels: null, turns: [], ended: false, error: "no audio device", connectionId: null },
        }),
      },
    });
    h.useStore.getState().clearLiveError(h.TAB);
    expect(live()).toMatchObject({ phase: "working", error: null });

    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "error", levels: null, turns: [], ended: true, error: "stream dropped", connectionId: null },
        }),
      },
    });
    h.useStore.getState().clearLiveError(h.TAB);
    expect(live()).toBeNull();
  });

  it("start after a live_end sends again (omp owns the session truth)", async () => {
    withVersion("18.14.0");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
          live: { phase: "listening", levels: null, turns: [], ended: true, error: null, connectionId: null },
        }),
      },
    });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await starting;
    expect(live()).toMatchObject({ phase: "connecting", ended: false });
  });

  // #968: the peer runs in this renderer and only signaling crosses to the
  // session host, so a joined remote-instance tab starts its own call: the
  // offer rides rpc:send, which main routes to the owning instance.
  it("start on a remote-instance-owned tab connects this client's peer", async () => {
    withVersion("18.14.0");
    h.backendState = remoteOwnedState(h.TAB, "inst-1");
    h.useStore.setState({ state: h.backendState });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const connect = h.sent.find((s) => s.cmd.type === "live_connect");
    expect(connect).toMatchObject({ tabId: h.TAB, cmd: { sdpOffer: h.livePeers[0]!.offer } });
    h.respond(h.TAB, connect!.cmd, { sdpAnswer: "v=0 remote-host-answer" });
    await starting;
    expect(h.livePeers[0]!.answer).toBe("v=0 remote-host-answer");
    expect(peekTabRuntime(h.TAB)?.liveArmed).toBe(true);
  });

  it("start from a client with no WebRTC or microphone sends nothing", async () => {
    // Node has neither, like a non-secure http://<lan-ip> origin.
    setLivePeerFactoryForTests(null);
    try {
      withVersion("18.14.0");
      await h.useStore.getState().startLiveVoice(h.TAB);
      expect(h.sent.filter((s) => s.cmd.type === "live_connect")).toEqual([]);
      expect(live()).toBeNull();
      expect(peekTabRuntime(h.TAB)?.liveArmed).not.toBe(true);
    } finally {
      setLivePeerFactoryForTests(h.fakeLivePeerFactory);
    }
  });

  // #968: a remote web client's peer dies with its page; without a stop the
  // session host keeps omp's half of the call open.
  it("page unload closes this renderer's peer and sends live_stop to the host", async () => {
    withVersion("18.14.0");
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent.find((s) => s.cmd.type === "live_connect")!.cmd, {});
    await starting;
    h.sent.length = 0;
    stopOwnedLiveCallsForUnload();
    expect(h.livePeers[0]!.closed).toBe(true);
    expect(h.sent.map((s) => [s.tabId, s.cmd.type])).toEqual([[h.TAB, "live_stop"]]);
    // A second unload event finds no peer and sends nothing more.
    stopOwnedLiveCallsForUnload();
    expect(h.sent).toHaveLength(1);
  });

  it("tab departure parks locally owned transient-error and levels-only calls through the common switch", async () => {
    const machinery = createMachinery(h.useStore.setState, h.useStore.getState, h.useStore);
    const uninstall = installLiveVoiceParkResumeGuard(h.useStore, machinery);
    try {
      for (const kind of ["transient-error", "levels-only"] as const) {
        withVersion("18.14.0");
        h.useStore.setState({ activeTabId: h.TAB });
        h.sent.length = 0;
        const starting = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        if (kind === "levels-only") {
          h.useStore.getState().reportLiveLevels(h.TAB, 0.3, 0);
        }
        h.respond(h.TAB, h.sent[0]!.cmd, {});
        await starting;
        if (kind === "transient-error") {
          h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "muted" });
          const talking = h.useStore.getState().setLiveTalking(h.TAB, true);
          const command = h.sent.find(({ cmd }) => cmd.type === "live_mute" && cmd.muted === false)!;
          h.respond(h.TAB, command.cmd, "temporary command failure", false);
          await talking;
          expect(live()?.error).toBeTruthy();
        } else {
          expect(live()).toMatchObject({ phase: null, levels: { input: 0.3, output: 0 }, ended: false });
        }
        h.sent.length = 0;
        h.useStore.setState({ activeTabId: "another-tab" });
        expect(h.sent.map(({ tabId, cmd }) => [tabId, cmd.type])).toEqual([[h.TAB, "live_stop"]]);
        expect(h.useStore.getState().liveVoice[h.TAB]).toMatchObject({ armed: true, parked: true });
        h.respond(h.TAB, h.sent[0]!.cmd, {});
        await h.flushMicrotasks();
        expect(live()?.ended).toBe(true);
        expect(h.sent.filter(({ cmd }) => cmd.type === "live_connect")).toHaveLength(0);
        await h.useStore.getState().stopLiveVoice(h.TAB);
      }
    } finally {
      uninstall();
    }
  });

  // #827: a live call whose handshake never completes must end with a
  // restartable error instead of sitting on `connecting` forever.
  describe("connecting watchdog (issue #827)", () => {
    it("the watchdog ends a stalled connect and the owner closes the call", async () => {
      withVersion("18.14.0");
      vi.useFakeTimers();
      try {
        const starting = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        h.respond(h.TAB, h.sent[0]!.cmd, {});
        await starting;
        const before = h.sent.length;
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS - 1);
        expect(live()).toMatchObject({ phase: "connecting", ended: false });
        expect(h.sent).toHaveLength(before);
        await vi.advanceTimersByTimeAsync(2);
        expect(live()).toMatchObject({
          ended: true,
          error: "the live call did not connect — try again",
        });
        expect(h.sent.filter(({ cmd }) => cmd.type === "live_stop")).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a listening phase disarms the watchdog", async () => {
      withVersion("18.14.0");
      vi.useFakeTimers();
      try {
        const starting = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        h.respond(h.TAB, h.sent[0]!.cmd, {});
        await starting;
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
        const before = h.sent.length;
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS + 1_000);
        expect(h.sent).toHaveLength(before);
        expect(live()).toMatchObject({ phase: "listening", ended: false, error: null });
      } finally {
        vi.useRealTimers();
      }
    });

    it("a connecting phase frame alone arms the watchdog for a late viewer", async () => {
      withVersion("18.14.0");
      vi.useFakeTimers();
      try {
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
        expect(live()).toMatchObject({ phase: "connecting", ended: false });
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS);
        expect(live()).toMatchObject({
          ended: true,
          error: "the live call did not connect — try again",
        });
        // A late viewer never owns the call: no close is dispatched.
        expect(h.sent.filter(({ cmd }) => cmd.type === "live_stop")).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("the verdict ignores non-connecting states", async () => {
      withVersion("18.14.0");
      const seeds: (LiveSnapshot | null)[] = [
        { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: null },
        { phase: "connecting", levels: null, turns: [], ended: true, error: null, connectionId: null },
        null,
      ];
      for (const seed of seeds) {
        h.sent.length = 0;
        h.useStore.setState({
          rpc: {
            [h.TAB]: rpcTabState({
              capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
              live: seed === null ? null : { ...seed },
            }),
          },
        });
        h.useStore.getState().abandonStalledLiveConnect(h.TAB);
        expect(h.sent).toEqual([]);
        expect(h.useStore.getState().rpc[h.TAB]?.live ?? null).toEqual(seed);
      }
    });

    it("a failed stop ends the call and unblocks a restart", async () => {
      withVersion("18.14.0");
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
            live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: null },
          }),
        },
      });
      const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
      const stopCmd = h.sent.find(({ cmd }) => cmd.type === "live_stop")!.cmd;
      h.respond(h.TAB, stopCmd, "backend wedged", false);
      await stopping;
      // The regression the bug report names: an un-ended wedged call made
      // every retry a silent no-op.
      expect(live()).toMatchObject({
        ended: true,
        error: "the live voice command could not be sent",
      });
      h.sent.length = 0;
      const starting = h.useStore.getState().startLiveVoice(h.TAB);
      await h.flushMicrotasks();
      expect(h.sent.filter(({ cmd }) => cmd.type === "live_connect")).toHaveLength(1);
      h.respond(h.TAB, h.sent[0]!.cmd, {});
      await starting;
      expect(live()).toMatchObject({ phase: "connecting", ended: false });
    });

    it("an ended snapshot restarts the clock on the next start", async () => {
      withVersion("18.14.0");
      vi.useFakeTimers();
      try {
        const starting = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        h.respond(h.TAB, h.sent[0]!.cmd, {});
        await starting;
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS);
        expect(live()).toMatchObject({ ended: true });
        const stopCmd = h.sent.find(({ cmd }) => cmd.type === "live_stop")!.cmd;
        h.respond(h.TAB, stopCmd, {});
        await h.flushMicrotasks();
        // No loop without a start: an ended snapshot fires nothing further.
        const afterFirst = h.sent.length;
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS);
        expect(h.sent).toHaveLength(afterFirst);
        const restarting = h.useStore.getState().startLiveVoice(h.TAB);
        await h.flushMicrotasks();
        const startCmd = h.sent.findLast(({ cmd }) => cmd.type === "live_connect")!.cmd;
        expect(startCmd).toMatchObject({ type: "live_connect" });
        h.respond(h.TAB, startCmd, {});
        await restarting;
        expect(live()).toMatchObject({ phase: "connecting", ended: false });
        await vi.advanceTimersByTimeAsync(LIVE_CONNECT_TIMEOUT_MS);
        expect(live()).toMatchObject({
          ended: true,
          error: "the live call did not connect — try again",
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("live voice in plan review", () => {
  const version = { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot;
  const acknowledged = new Set<Record<string, unknown>>();
  const verbs = (type: string) => h.sent.filter((entry) => entry.cmd.type === type);
  const tab = () => h.useStore.getState().rpc[h.TAB]!;
  const ack = async (type: string, success = true): Promise<void> => {
    const entry = verbs(type).find((candidate) => !acknowledged.has(candidate.cmd));
    if (entry === undefined) throw new Error(`No pending ${type}`);
    acknowledged.add(entry.cmd);
    h.respond(h.TAB, entry.cmd, success ? {} : "voice device rejected", success);
    await h.flushMicrotasks();
  };
  const arm = async (): Promise<void> => {
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    await ack("live_connect");
    await starting;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    h.sent.length = 0;
  };
  const present = async (id = "review-one", source = "# Authored plan\n\nPreserve the exact verification tail."): Promise<void> => {
    h.mockBackend.readPlanFile.mockResolvedValueOnce(source);
    h.useStore.getState().acceptPlanReview(h.TAB, {
      frame: { id },
      request: { title: id, planFilePath: "local://voice-plan.md", planAbsPath: "/p/voice-plan.md" },
    });
    await h.flushMicrotasks();
  };
  /** What the nth call learns once its session starts (#1001): the plan
   *  rides its peer's context appends, never `instructions`. `text` joins
   *  every append; `spoken` lists the speakable ones. */
  const callContext = (n: number): { text: string; spoken: string[] } => {
    const offer = verbs("live_connect")[n]!.cmd.sdpOffer;
    const peer = h.livePeers.find((candidate) => candidate.offer === offer)!;
    if (peer.sentEvents.length === 0) peer.events.onSessionStarted();
    const appends = peer.sentEvents as { channel?: string; content: { text: string }[] }[];
    return {
      text: appends.map((append) => append.content[0]!.text).join(""),
      spoken: appends.filter((append) => append.channel === undefined).map((append) => append.content[0]!.text),
    };
  };
  const BRIEFING = /^Brief the user on the plan under review now/;

  beforeEach(() => {
    acknowledged.clear();
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ capabilities: version }) },
    });
  });

  it("a ready unarmed gate never opens the microphone; explanation clicks share one start with the full artifact", async () => {
    const tail = "Verification tail retained beyond the ordinary voice envelope.";
    await present("large-artifact", `# Full artifact\n\n${"Authored detail. ".repeat(2_000)}\n\n${tail}`);
    expect(tab().planVoice).toMatchObject({ ready: true, busy: false, error: null });
    expect(verbs("live_connect")).toHaveLength(0);
    const first = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    const second = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    const third = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(1);
    const context = callContext(0);
    expect(context.text).toContain(tail);
    expect(context.text).toContain("Full artifact");
    expect(String(verbs("live_connect")[0]!.cmd.instructions)).not.toContain("Full artifact");
    expect(context.spoken).toEqual([expect.stringMatching(BRIEFING)]);
    expect(tab().planVoice.busy).toBe(true);
    await ack("live_connect");
    await Promise.all([first, second, third]);
    for (const phase of ["listening", "speaking", "listening"])
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase });
    h.useStore.getState().reconcileLivePlanReview(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(1);
    expect(verbs("live_stop")).toHaveLength(0);
    expect(tab().planReview).not.toBeNull();
    expect(verbs("extension_ui_response")).toHaveLength(0);
    expect(peekTabRuntime(h.TAB)?.livePendingFeedback).toEqual([]);
  });

  it("ready HTML provenance, not old preparation or unloaded bytes, admits the review context", async () => {
    await preloadHtmlPlanReviewText();
    const reading = h.deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(reading.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, {
      frame: { id: "html-review" },
      request: {
        title: "HTML artifact", planFilePath: "local://voice-plan.html",
        planAbsPath: "/p/voice-plan.html", sourceHash: "current-hash",
      },
    });
    h.useStore.getState().setPlanReadiness(h.TAB, {
      sourceKey: "old-source", status: "ready", identity: "current-hash",
    });
    await h.useStore.getState().explainPlanVoice(h.TAB);
    expect(verbs("live_connect")).toHaveLength(0);
    reading.resolve("<h1>HTML artifact</h1><p>Exact HTML verification.</p>");
    await h.flushMicrotasks();
    expect(tab().planVoice.ready).toBe(false);
    const sourceKey = tab().planSourceKey!;
    h.useStore.getState().setPlanReadiness(h.TAB, { sourceKey, status: "ready", identity: "wrong-hash" });
    expect(tab().planVoice.ready).toBe(false);
    h.useStore.getState().setPlanReadiness(h.TAB, { sourceKey, status: "ready", identity: "current-hash" });
    expect(tab().planVoice.ready).toBe(true);
    const explaining = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    expect(callContext(0).text).toContain("Exact HTML verification.");
    await ack("live_connect");
    await explaining;
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledTimes(1);
  });

  it("an active owned call stops before refresh, preserving the spoken recap and keeping gate decisions human", async () => {
    await arm();
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 1, text: "Please retain the compatibility decision", final: true,
    });
    await present();
    expect(verbs("live_stop")).toHaveLength(1);
    expect(verbs("live_connect")).toHaveLength(0);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(1);
    const context = callContext(0);
    expect(context.text).toContain("Please retain the compatibility decision");
    expect(context.text).toContain("Preserve the exact verification tail.");
    // The first presentation of a gate requests its one automatic overview.
    expect(context.spoken).toEqual([expect.stringMatching(BRIEFING)]);
    await ack("live_connect");
    expect(h.sent.filter((entry) => entry.cmd.type === "live_stop" || entry.cmd.type === "live_connect")
      .map((entry) => entry.cmd.type)).toEqual(["live_stop", "live_connect"]);
    expect(tab().planReview).not.toBeNull();
    expect(verbs("extension_ui_response")).toHaveLength(0);
  });

  it("explicit stop clears talking and ignores a late talk acknowledgement", async () => {
    await arm();
    const talking = h.useStore.getState().setLiveTalking(h.TAB, true);
    expect(h.useStore.getState().liveVoice[h.TAB]?.talking).toBe(true);
    const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
    expect(peekTabRuntime(h.TAB)?.liveTalking).not.toBe(true);
    await ack("live_stop");
    await stopping;
    await ack("live_mute", false);
    await talking;
    expect(peekTabRuntime(h.TAB)?.liveTalking).not.toBe(true);
    expect(tab().live?.error).toBeNull();
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    await ack("live_connect");
    await starting;
    expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false, true]);
    expect(h.useStore.getState().liveVoice[h.TAB]?.talking).toBe(false);
  });

  it("an explanation reconnect while talking clears talking, and the new call is re-muted", async () => {
    await arm();
    await present();
    await ack("live_stop");
    await ack("live_connect");
    await ack("live_mute");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "muted" });
    h.sent.length = 0;
    const talking = h.useStore.getState().setLiveTalking(h.TAB, true);
    await ack("live_mute");
    await talking;
    expect(h.useStore.getState().liveVoice[h.TAB]?.talking).toBe(true);
    const first = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    const second = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_stop")).toHaveLength(1);
    expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(false);
    expect(h.useStore.getState().liveVoice[h.TAB]?.talking).toBe(false);
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(1);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeDefined();
    await ack("live_connect");
    await Promise.all([first, second]);
    expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false, true]);
    expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(false);
    await ack("live_mute");
  });

  it("an explanation upgrades a context refresh while its stop is pending instead of queueing a second reconnect", async () => {
    await arm();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "muted" });
    await present();
    const explaining = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    await ack("live_stop");
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeDefined();
    await ack("live_connect");
    await explaining;
    expect(verbs("live_stop")).toHaveLength(1);
    expect(verbs("live_connect")).toHaveLength(1);
  });

  it("a call owned by another view refuses explanation without disturbing that call", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({
      capabilities: version,
      live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: "elsewhere" },
    }) } });
    await present();
    await h.useStore.getState().explainPlanVoice(h.TAB);
    expect(tab().planVoice).toMatchObject({ ready: true, busy: false, error: expect.any(String) });
    expect(tab().live?.connectionId).toBe("elsewhere");
    expect(verbs("live_stop")).toHaveLength(0);
    expect(verbs("live_connect")).toHaveLength(0);
  });

  it("an intentional first explanation owns its successful call even when phase frames precede its acknowledgement", async () => {
    await present();
    const explaining = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    expect(tab().planVoice.error).toBeNull();
    await ack("live_connect");
    await explaining;
    expect(tab().live).toMatchObject({ phase: "listening", ended: false });
    expect(h.useStore.getState().liveVoice[h.TAB]?.armed).toBe(true);
    expect(verbs("live_stop")).toHaveLength(0);
    expect(verbs("live_connect")).toHaveLength(1);
    expect(verbs("extension_ui_response")).toHaveLength(0);
  });

  it("a transient command error does not let a refresh start before the owned call stops", async () => {
    await arm();
    await present();
    await ack("live_stop");
    await ack("live_connect");
    h.useStore.setState({ rpc: { [h.TAB]: { ...tab(), live: { ...tab().live!, error: "Mute command rejected" } } } });
    const explaining = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_stop")).toHaveLength(2);
    expect(verbs("live_connect")).toHaveLength(1);
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(2);
    await ack("live_connect");
    await explaining;
    expect(tab().live?.error).toBeNull();
  });

  it("failed startup stays visible and does not auto-retry on phase, reopen, or reconciliation; manual retry works", async () => {
    await arm();
    await present();
    await ack("live_stop");
    await ack("live_connect", false);
    expect(tab().live?.error).toBeTruthy();
    for (const phase of ["listening", "muted", "listening"])
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase });
    h.useStore.getState().deferPlanReview(h.TAB);
    h.useStore.getState().showPlanReview(h.TAB);
    h.useStore.getState().reconcileLivePlanReview(h.TAB);
    h.useStore.setState({ activeTabId: null });
    h.useStore.setState({ activeTabId: h.TAB });
    await h.useStore.getState().switchLiveVoice(h.TAB, { mode: "wake" });
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(1);
    const retrying = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    await ack("live_connect");
    await retrying;
    expect(verbs("live_connect")).toHaveLength(2);
  });

  it("failed stop never opens a second call or retries automatically", async () => {
    await arm();
    await present();
    await ack("live_stop", false);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    h.useStore.getState().reconcileLivePlanReview(h.TAB);
    await h.flushMicrotasks();
    expect(tab().live).toMatchObject({ ended: false, error: expect.any(String) });
    expect(verbs("live_connect")).toHaveLength(0);
    expect(verbs("live_stop")).toHaveLength(1);
  });

  it.each([false, true])("replacement during stop admits only the newest artifact and folds the recap once (early end: %s)", async (earlyEnd) => {
    await arm();
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 1, text: "One retained question", final: true,
    });
    await present("obsolete", "# Obsolete context");
    await present("replacement", "# Replacement context\n\nNewest verification.");
    expect(verbs("live_stop")).toHaveLength(1);
    if (earlyEnd) h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(1);
    const context = callContext(0).text;
    expect(context).toContain("Replacement context");
    expect(context).not.toContain("Obsolete context");
    expect(context.match(/One retained question/g)).toHaveLength(1);
    await ack("live_connect");
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBe(tab().planSourceKey);
  });

  it.each([false, true])("replacement during start closes the stale call before installing the newest artifact (early end: %s)", async (earlyEnd) => {
    await arm();
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 1, text: "One retained question", final: true,
    });
    await present("obsolete", "# Obsolete context");
    await ack("live_stop");
    const obsoleteSource = tab().planSourceKey;
    const obsoleteOverview = peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey;
    expect(verbs("live_connect")).toHaveLength(1);
    await present("replacement", "# Replacement context\n\nNewest verification.");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    if (earlyEnd) h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    await ack("live_connect");
    expect(verbs("live_stop")).toHaveLength(2);
    expect(verbs("live_connect")).toHaveLength(1);
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).not.toBe(obsoleteSource);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    if (earlyEnd) h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(2);
    const context = callContext(1).text;
    expect(context).toContain("Replacement context");
    expect(context).not.toContain("Obsolete context");
    expect(context.match(/One retained question/g)).toHaveLength(1);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).not.toBe(obsoleteOverview);
    await ack("live_connect");
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBe(tab().planSourceKey);
    expect(h.sent.map((entry) => entry.cmd.type)).toEqual([
      "live_stop", "live_connect", "live_mute", "live_stop", "live_connect", "live_mute",
    ]);
  });

  it.each(["stop", "stale-start-close"])("replacement cannot wake after a failed %s even when live_end arrived early", async (failure) => {
    await arm();
    await present("obsolete", "# Obsolete context");
    if (failure === "stale-start-close") await ack("live_stop");
    await present("replacement", "# Replacement context");
    if (failure === "stale-start-close") await ack("live_connect");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    await ack("live_stop", false);
    h.useStore.getState().reconcileLivePlanReview(h.TAB);
    h.useStore.getState().deferPlanReview(h.TAB);
    h.useStore.getState().showPlanReview(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(failure === "stop" ? 0 : 1);
    expect(peekTabRuntime(h.TAB)?.liveReviewFailedSourceKey).toBe(tab().planSourceKey);
    expect(tab().live?.error).toBeTruthy();
  });

  it("deferral during stop cancels wake, then reopening requests context once and remembers that request", async () => {
    await arm();
    await present();
    h.useStore.getState().deferPlanReview(h.TAB);
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(0);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    h.useStore.getState().showPlanReview(h.TAB);
    await h.flushMicrotasks();
    await ack("live_connect");
    const requested = peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey;
    expect(requested).toBeDefined();
    h.useStore.getState().deferPlanReview(h.TAB);
    h.useStore.getState().showPlanReview(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(1);
    expect(verbs("live_stop")).toHaveLength(1);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBe(requested);
  });

  it.each(["explicit", "visibility"])("a later %s start carries a deferred plan without claiming its initial overview", async (kind) => {
    if (kind === "visibility") await arm();
    await present();
    h.useStore.getState().deferPlanReview(h.TAB);
    if (kind === "visibility") await ack("live_stop");
    const starting = kind === "explicit"
      ? h.useStore.getState().startLiveVoice(h.TAB)
      : h.useStore.getState().switchLiveVoice(h.TAB, { mode: "wake" });
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(1);
    expect(callContext(0).text).toContain("Preserve the exact verification tail.");
    expect(callContext(0).spoken).toEqual([]);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    await ack("live_connect");
    await starting;
    expect(tab().planDeferred).toBe(true);
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBe(tab().planSourceKey);
    expect(verbs("extension_ui_response")).toHaveLength(0);
  });

  it("retirement clears the gate immediately and reconnects without artifact-only instructions while retaining conversation", async () => {
    await arm();
    await present();
    await ack("live_stop");
    await ack("live_connect");
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 1, text: "Retain our release discussion", final: true,
    });
    h.useStore.getState().clearPlanReview(h.TAB);
    expect(tab().planReview).toBeNull();
    expect(verbs("live_stop")).toHaveLength(2);
    expect(verbs("live_connect")).toHaveLength(1);
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(2);
    const context = callContext(1).text;
    expect(context).toContain("Retain our release discussion");
    expect(context).not.toContain("Preserve the exact verification tail.");
    expect(context).not.toContain("local://voice-plan.md");
    await ack("live_connect");
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBeNull();
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
  });

  it("returning to a parked review carries its context without requesting the initial overview again", async () => {
    await arm();
    await present();
    await ack("live_stop");
    await ack("live_connect");
    const requested = peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey;
    const parking = h.useStore.getState().switchLiveVoice(h.TAB, { mode: "park" });
    await h.flushMicrotasks();
    h.useStore.setState({ activeTabId: null });
    await ack("live_stop");
    await parking;
    h.useStore.setState({ activeTabId: h.TAB });
    const returning = h.useStore.getState().switchLiveVoice(h.TAB, { mode: "wake" });
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(2);
    expect(callContext(1).text).toContain("Preserve the exact verification tail.");
    expect(callContext(1).spoken).toEqual([]);
    await ack("live_connect");
    await returning;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    await h.flushMicrotasks();
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBe(requested);
    expect(verbs("live_connect")).toHaveLength(2);
  });

  it("tab departure during stop cannot reopen an unviewed microphone", async () => {
    await arm();
    await present();
    h.useStore.setState({ activeTabId: null });
    await ack("live_stop");
    expect(verbs("live_connect")).toHaveLength(0);
    expect(tab().live?.ended).toBe(true);
    expect(h.useStore.getState().liveVoice[h.TAB]?.armed).toBe(true);
  });

  it("a failed stop response does not wake even when live_end arrived before that response", async () => {
    await arm();
    await present();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    await ack("live_stop", false);
    h.useStore.getState().reconcileLivePlanReview(h.TAB);
    await h.flushMicrotasks();
    expect(verbs("live_connect")).toHaveLength(0);
    expect(tab().live?.error).toBeTruthy();
  });

  it("stopping an initial explanation before its ack disarms it and quiet-closes the late call", async () => {
    await present();
    const explaining = h.useStore.getState().explainPlanVoice(h.TAB);
    await h.flushMicrotasks();
    expect(tab().live).toBeNull();
    await h.useStore.getState().stopLiveVoice(h.TAB);
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
    await ack("live_connect");
    await explaining;
    expect(verbs("live_stop")).toHaveLength(1);
    expect(h.useStore.getState().liveVoice[h.TAB]).toBeUndefined();
    expect(tab().live).toBeNull();
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBeNull();
    await ack("live_stop");
    expect(peekTabRuntime(h.TAB)?.liveReviewTextCache).toBeUndefined();
  });

  it("an older failed talk request cannot roll back a newer one", async () => {
    vi.useFakeTimers();
    try {
      await arm();
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      await h.useStore.getState().setLiveTalking(h.TAB, false);
      vi.advanceTimersByTime(LIVE_TALK_RELEASE_TAIL_MS);
      const pressingAgain = h.useStore.getState().setLiveTalking(h.TAB, true);
      expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false, true, false]);
      await ack("live_mute", false);
      await pressing;
      expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(true);
      expect(h.useStore.getState().liveVoice[h.TAB]?.talking).toBe(true);
      expect(tab().live?.error).toBeNull();
      await ack("live_mute");
      await ack("live_mute");
      await pressingAgain;
      expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(true);
      expect(tab().live?.error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a delayed stop acknowledgment cannot overwrite a different connection in the same runtime", async () => {
    await arm();
    const parking = h.useStore.getState().parkLiveVoice(h.TAB);
    const current = { ...tab().live!, connectionId: "new-connection", phase: "listening" as const };
    h.useStore.setState({ rpc: { [h.TAB]: { ...tab(), live: current } } });
    await ack("live_stop");
    await parking;
    expect(tab().live).toBe(current);
    expect(tab().live?.ended).toBe(false);
  });

  it("a delayed stop acknowledgment cannot end a new connection or a replacement runtime", async () => {
    await arm();
    const parking = h.useStore.getState().parkLiveVoice(h.TAB);
    const oldStop = verbs("live_stop")[0]!;
    resetTabRuntimesForTests();
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ capabilities: version }) } });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    await ack("live_connect");
    await starting;
    const current = tab().live;
    h.respond(h.TAB, oldStop.cmd, {});
    await parking;
    expect(tab().live).toBe(current);
    expect(h.useStore.getState().liveVoice[h.TAB]?.armed).toBe(true);
  });

  it("cancelling a release tail via acceptPlanReview or deferPlanReview closes the mic immediately", async () => {
    vi.useFakeTimers();
    try {
      await arm();
      const peer = h.livePeers.at(-1)!;
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      await ack("live_mute");
      await pressing;
      expect(peer.micEnabled).toBe(true);

      await h.useStore.getState().setLiveTalking(h.TAB, false);
      // Still inside the 800 ms release tail: mic remains open until tail fires.
      expect(peer.micEnabled).toBe(true);
      expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false]);

      // Entering Plan Review cancels timers before the tail expires; mic must close synchronously.
      h.mockBackend.readPlanFile.mockReturnValueOnce(h.deferred<string | null>().promise);
      h.useStore.getState().acceptPlanReview(h.TAB, {
        frame: { id: "tail-review" },
        request: { title: "tail-review", planFilePath: "local://tail-plan.html", planAbsPath: "/p/tail-plan.html" },
      });
      expect(peer.micEnabled).toBe(false);
      expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false, true]);
      await ack("live_mute");

      // Repeat for deferPlanReview during a release tail.
      const pressingAgain = h.useStore.getState().setLiveTalking(h.TAB, true);
      await ack("live_mute");
      await pressingAgain;
      expect(peer.micEnabled).toBe(true);
      await h.useStore.getState().setLiveTalking(h.TAB, false);
      expect(peer.micEnabled).toBe(true);
      h.useStore.getState().deferPlanReview(h.TAB);
      expect(peer.micEnabled).toBe(false);
      expect(verbs("live_mute").map((entry) => entry.cmd.muted)).toEqual([false, true, false, true]);
      await ack("live_mute");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects hold-to-talk while a plan-review reconnect is in flight and keeps the new peer muted", async () => {
    await arm();
    await present();
    await ack("live_stop");
    // live_connect is now in flight on the replacement peer.
    const replacementPeer = h.livePeers.at(-1)!;
    expect(replacementPeer.micEnabled).toBe(false);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    const muteCountBefore = verbs("live_mute").length;

    await h.useStore.getState().setLiveTalking(h.TAB, true);
    expect(replacementPeer.micEnabled).toBe(false);
    expect(peekTabRuntime(h.TAB)?.liveTalking).not.toBe(true);
    expect(verbs("live_mute")).toHaveLength(muteCountBefore);

    await ack("live_connect");
    expect(replacementPeer.micEnabled).toBe(false);
    expect(peekTabRuntime(h.TAB)?.liveTalking).toBe(false);
  });
});

describe("prompt wire block order (issue #1139, ADR-0092)", () => {
  const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const grant: ArtifactReference = { version: 1, referenceId: id(1), ownerInstanceId: id(2), artifactId: id(3), codeRevisionId: id(4), dataSnapshotId: id(5), title: "Budget", machine: "desk-main", snapshotAt: "2026-11-09T06:00:00.000Z", includeData: false, manifestUri: `omp-ui://artifacts/reference/${id(1)}/manifest`, definitionUri: `omp-ui://artifacts/reference/${id(1)}/definition` };
  const entry: ArtifactRefreshEntry = { version: 1, refreshRequestId: id(6), artifactId: id(3), title: "Budget", datasetIds: ["rows"] };
  const session: SessionReference = { title: "Other", sessionId: "other", machine: "desk-main", path: "/saved/other.jsonl" };
  const annotation = { quote: "the total row", comment: "recount it" };
  const DOCUMENT_BLOCK = "<attached documents>\nspec.pdf: /tmp/spec.pdf\n</attached documents>";

  beforeEach(() => {
    h.backendState = { ...h.stateWithRecord("sess-1"), artifactLibraryEnabled: true };
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() }, artifactDrafts: {}, artifactRefreshDrafts: {} });
    h.sent.length = 0;
  });

  /** The pinned nesting, restated as a fixture: refresh outermost, documents
   *  terminal on the prose, the routing suffix last. `docs` mirrors what the
   *  call site actually passed — no docRefs, no document block. */
  const wire = (message: string, files?: readonly string[], docs: readonly { name: string; path: string }[] = [{ name: "spec.pdf", path: "/tmp/spec.pdf" }]): string =>
    withArtifactRefreshContext(
      withAttachmentRoutingContext(
        withDocumentContext(
          withSessionReferenceContext(
            withArtifactReferenceContext(withAnnotationContext(message, [annotation]), [grant]),
            [session],
          ),
          docs,
        ),
        files?.length ?? 0,
        files,
      ),
      [entry],
    );

  const attachments = { annotations: [annotation], references: [session], artifactReferences: [grant], refreshes: [entry] };

  it("sends every block in order with the refresh block leading and the routing suffix last", async () => {
    const sending = h.useStore.getState().sendPrompt(h.TAB, "recollect", "prompt", [{ type: "image", data: "AAA=", mimeType: "image/png" }], [{ name: "spec.pdf", path: "/tmp/spec.pdf" }], attachments);
    await h.flushMicrotasks();
    const frame = h.sent.find((sent) => sent.cmd.type === "prompt")!;
    expect(frame.cmd.message).toBe(wire("recollect", ["/tmp/omp-ui-attach/png-copy"]));
    // The leading position is what makes the block bind at admission.
    expect(String(frame.cmd.message).startsWith(`<artifact refresh>\n${ARTIFACT_REFRESH_HINT}\n- request: ${id(6)}`)).toBe(true);
    expect(splitArtifactRefreshContext(String(frame.cmd.message)).text).toContain(DOCUMENT_BLOCK);
    h.respond(h.TAB, frame.cmd, {});
    await sending;
  });

  it("wraps a refresh-only interrupt identically and keeps images as the terminal suffix", async () => {
    const aborting = h.useStore.getState().abortAndPrompt(h.TAB, "recollect now");
    await h.flushMicrotasks();
    expect(h.sent[0]!.cmd).toEqual({ type: "abort_and_prompt", message: "recollect now", id: expect.anything() });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await aborting;
    h.sent.length = 0;
    const interrupt = h.useStore.getState().abortAndPrompt(h.TAB, "recollect now", [{ type: "image", data: "AAA=", mimeType: "image/png" }], undefined, attachments);
    await h.flushMicrotasks();
    expect(h.sent[0]!.cmd).toMatchObject({
      type: "abort_and_prompt",
      message: wire("recollect now", ["/tmp/omp-ui-attach/png-copy"], []),
    });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await interrupt;
  });

  it("sends the read/archive reference hint without a capabilities snapshot", async () => {
    const sending = h.useStore.getState().sendPrompt(h.TAB, "compare", "prompt", undefined, undefined, { references: [session] });
    await h.flushMicrotasks();
    const frame = h.sent.find((sent) => sent.cmd.type === "prompt")!;
    expect(String(frame.cmd.message).startsWith(`<session references>\n${SESSION_REFERENCE_HINT_V2}\n`)).toBe(true);
    expect(splitSessionReferenceContext(String(frame.cmd.message)).references).toEqual([session]);
    h.respond(h.TAB, frame.cmd, {});
    await sending;
  });

  it("holds the same wire text a send would have built", async () => {
    const held = wire("recollect later");
    await expect(h.useStore.getState().holdPrompt(h.TAB, "recollect later", 2000000000000, [], [{ name: "spec.pdf", path: "/tmp/spec.pdf" }], attachments)).resolves.toBe(true);
    expect(h.mockBackend.holdPrompt).toHaveBeenCalledWith(h.TAB, {
      text: held,
      preview: "recollect later",
      images: [],
      documents: ["/tmp/spec.pdf"],
      resetAtMs: 2000000000000,
    });
    expect(parseArtifactPromptReferences(held)).toEqual([expect.objectContaining({ referenceId: id(1) })]);
  });

  it("retires submitted chips together and keeps both on a rejection", async () => {
    h.useStore.getState().attachArtifactReference(h.TAB, { ...grant, instanceId: null });
    h.useStore.getState().attachArtifactRefresh(h.TAB, entry);
    const sending = h.useStore.getState().sendPrompt(h.TAB, "recollect", "prompt", [], [], attachments);
    const frame = h.sent.find((sent) => sent.cmd.type === "prompt")!;
    h.respond(h.TAB, frame.cmd, {});
    await expect(sending).resolves.toBe(true);
    expect(h.useStore.getState().artifactDrafts[h.TAB]).toEqual([]);
    expect(h.useStore.getState().artifactRefreshDrafts[h.TAB]).toEqual([]);
    h.useStore.getState().attachArtifactReference(h.TAB, { ...grant, instanceId: null });
    h.useStore.getState().attachArtifactRefresh(h.TAB, entry);
    const rejected = h.useStore.getState().sendPrompt(h.TAB, "recollect", "prompt", [], [], attachments);
    h.respond(h.TAB, h.sent.at(-1)!.cmd, "rejected", false);
    await expect(rejected).resolves.toBe(false);
    expect(h.useStore.getState().artifactDrafts[h.TAB]).toHaveLength(1);
    expect(h.useStore.getState().artifactRefreshDrafts[h.TAB]).toEqual([entry]);
  });
});

describe("referenceSession (issue #984)", () => {
  const SOURCE = "source-tab";
  const appendNotice = vi.fn();

  /** The target tab plus one more local session to reference. */
  function withSource(sessionId: string | null): void {
    const state = h.stateWithRecord("sess-1", "dormant");
    const target = state.projects[0]!.sessions[0]!;
    state.projects[0]!.sessions.push({ ...target, tabId: SOURCE, sessionId, title: "Deploy fix" });
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })],
      rpc: { [h.TAB]: rpcTabState() },
      appendNotice,
    });
  }

  const queued = () => h.useStore.getState().rpc[h.TAB]?.composerQueue?.references;

  it("queues the owner's resolved reference, tagged with the owning instance", async () => {
    withSource("sess-ref");
    await h.useStore.getState().referenceSession(h.TAB, SOURCE);
    expect(h.mockBackend.sessionReference).toHaveBeenCalledWith(SOURCE);
    expect(queued()).toEqual([
      { sessionId: "sess-ref", title: "Deploy fix", machine: "box", path: "/s/lineage/ref.jsonl", instanceId: null },
    ]);
  });

  it("refuses a session on another instance without asking any host", async () => {
    withSource("sess-ref");
    const remote = remoteOwnedState("remote-tab", "inst-1");
    const state = { ...h.backendState, remoteInstances: remote.remoteInstances };
    h.useStore.setState({ state });
    await h.useStore.getState().referenceSession(h.TAB, "remote-tab");
    expect(h.mockBackend.sessionReference).not.toHaveBeenCalled();
    expect(queued()).toBeUndefined();
    expect(appendNotice).toHaveBeenCalledWith(h.TAB, expect.stringContaining("box-a"), "warn");
  });

  it("refuses the session itself and one with nothing saved", async () => {
    withSource(null);
    await h.useStore.getState().referenceSession(h.TAB, h.TAB);
    await h.useStore.getState().referenceSession(h.TAB, SOURCE);
    expect(h.mockBackend.sessionReference).not.toHaveBeenCalled();
    expect(queued()).toBeUndefined();
    expect(appendNotice).toHaveBeenCalledWith(h.TAB, expect.stringContaining("itself"), "warn");
    expect(appendNotice).toHaveBeenCalledWith(h.TAB, expect.stringContaining("saved transcript"), "warn");
  });
});

describe("omp 19.8.3 get_state convergence & slash refreshes (#1838)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
    h.sent.length = 0;
  });

  it("resets absent 19.8.3 fields on full get_state while partial frames preserve them", async () => {
    // Seed all 19.8.3 fields via refreshState (get_state full snapshot)
    const p1 = h.useStore.getState().refreshState(h.TAB);
    const cmd1 = h.sent.find((s) => s.cmd.type === "get_state")!.cmd;
    h.respond(h.TAB, cmd1, {
      fastModeSupported: true,
      advisorEnabled: true,
      advisors: [{ name: "watchdog", status: "running", model: { provider: "anthropic", id: "claude-opus-4-6" } }],
      extendedContextEnabled: true,
      computerActive: true,
    });
    await p1;
    let session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeSupported).toBe(true);
    expect(session.advisorEnabled).toBe(true);
    expect(session.advisors).toEqual([
      { name: "watchdog", status: "running", model: { provider: "anthropic", id: "claude-opus-4-6" } },
    ]);
    expect(session.extendedContextEnabled).toBe(true);
    expect(session.computerActive).toBe(true);

    // Partial frame (session_info_update) omitting them must preserve previous values
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "session_info_update",
      messageCount: 5,
    });
    session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeSupported).toBe(true);
    expect(session.advisorEnabled).toBe(true);
    expect(session.advisors).toHaveLength(1);
    expect(session.extendedContextEnabled).toBe(true);
    expect(session.computerActive).toBe(true);

    // Next full get_state omitting them resets each to its neutral default
    h.sent.length = 0;
    const p2 = h.useStore.getState().refreshState(h.TAB);
    const cmd2 = h.sent.find((s) => s.cmd.type === "get_state")!.cmd;
    h.respond(h.TAB, cmd2, { messageCount: 6 });
    await p2;
    session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeSupported).toBeNull();
    expect(session.advisorEnabled).toBeNull();
    expect(session.advisors).toBeNull();
    expect(session.extendedContextEnabled).toBe(false);
    expect(session.computerActive).toBe(false);
  });

  it.each(["extended-context", "computer", "advisor"])(
    "triggers get_state refresh after /%s slash command settles",
    async (name) => {
      h.useStore.setState({
        rpc: { [h.TAB]: rpcTabState({ commands: [{ name, description: "" }] }) },
      });
      const done = h.useStore.getState().runSlashCommand(h.TAB, `/${name}`);
      await h.flushMicrotasks();
      const promptCmd = h.sent.find((s) => s.cmd.type === "prompt")!.cmd;
      h.sent.length = 0;
      h.respond(h.TAB, promptCmd, { agentInvoked: false });
      await h.flushMicrotasks();
      const getStateCmd = h.sent.find((s) => s.cmd.type === "get_state");
      expect(getStateCmd).toBeDefined();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
      await done;
    },
  );
});

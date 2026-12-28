// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backendState } from "../test/fixtures";
import { REVIEW_PROSE } from "@omp-ui/core/native-share";
import { reviewBody, reviewHash, type ReviewSnapshot } from "@omp-ui/core/native-share-review";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./ComposerEditor", async () => {
  const React = await import("react");
  return {
    ComposerEditor: React.forwardRef(function MockEditor(
      props: {
        text: string;
        placeholder?: string;
        onEdit: (draft: string, from: number, to: number) => void;
        onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
        onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
      },
      ref: React.Ref<{ focus: () => void; read: () => { text: string; from: number; to: number } }>,
    ) {
      React.useImperativeHandle(ref, () => ({
        focus: () => {},
        read: () => ({ text: props.text, from: props.text.length, to: props.text.length }),
      }));
      return (
        <textarea
          aria-label="composer-input"
          value={props.text}
          placeholder={props.placeholder}
          onChange={(e) => props.onEdit(e.target.value, e.target.value.length, e.target.value.length)}
          onKeyDown={props.onKeyDown}
          onPaste={props.onPaste}
        />
      );
    }),
  };
});

const sendPromptMock = vi.fn(async () => true);

const backendMock = {
  rpcSend: vi.fn(),
  onRpcFrame: vi.fn(() => () => {}),
  onStateChanged: vi.fn(() => () => {}),
  onNativeShareState: vi.fn(() => () => {}),
  onNativeSharePresence: vi.fn(() => () => {}),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { Composer } = await import("./Composer");

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  sendPromptMock.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useStore.setState({
    state: backendState({
      guestSession: {
        guestId: "g-1",
        shareId: "s-1",
        tabId: "tab-shared",
        role: "participant",
        displayName: "Alex",
        hostLabel: "devbox",
      },
      projects: [
        {
          project: { path: "", name: "repo" } as never,
          sessions: [
            {
              tabId: "tab-shared",
              mode: "rpc-ui",
              live: "live",
              thinkingLevel: "medium",
              modelHold: null,
              approvalMode: "write",
              private: false,
              chat: false,
              pendingDialogs: [],
            } as never,
          ],
        },
      ],
    }),
    tabs: [{ tabId: "tab-shared", mode: "rpc-ui", projectCwd: "", hidden: false, instanceId: null }],
    activeTabId: "tab-shared",
    sendPrompt: sendPromptMock as never,
    reviewsByTab: {},
    reviewLocalByTab: {},
    composerChatMode: {},
    rpc: {
      "tab-shared": {
        model: { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic" },
        streaming: false,
        limits: null,
        extensionQueue: [],
        live: null,
        session: { queuedMessages: null, queuedMessageCount: 0, isStreaming: false },
        commands: [{ name: "plan", description: "Plan mode", source: "builtin" }],
        activeTurnKeywords: [],
        annotations: [],
        references: [],
        artifactReferences: [],
        artifactRefreshes: [],
      } as never,
    },
  });
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

describe("Composer guest participant mode", () => {
  const tabId = "tab-shared";
  const host = { key: "aa11", name: "Host", kind: "host" } as const;
  const snapshot: ReviewSnapshot = {
    epoch: "epoch", version: 2,
    threads: [{
      id: "thread", version: 2, resolved: true, changedBy: host, changedAtMs: 3,
      anchor: {
        source: { kind: "branch", path: "file.ts" }, revision: "a".repeat(64), quoteHash: "b".repeat(64),
        path: "file.ts", quote: "+work()", side: "new", status: "current",
        firstRow: 0, lastRow: 0, startLine: 7, endLine: 7,
      },
      messages: [
        { id: "root", text: "Do not send the parent", author: host, atMs: 1 },
        { id: "reply", text: "Check @literal ultrathink", author: { key: "bb22", name: "Bo", kind: "guest" }, atMs: 2 },
      ],
    }],
  };
  const preview = {
    epoch: snapshot.epoch, messageIds: ["reply"], previewHash: reviewHash(reviewBody(snapshot, ["reply"])),
  };
  function showPreview() {
    useStore.setState({
      reviewsByTab: { [tabId]: snapshot },
      reviewLocalByTab: { [tabId]: { drafts: {}, messageIds: preview.messageIds, preview } },
    });
  }
  function button(label: string) {
    return [...container!.querySelectorAll("button")].find(b => b.textContent?.trim() === label)!;
  }

  it("sends only the selected reply once, preserving People mode and its draft", async () => {
    const onPrompt = vi.fn();
    useStore.setState({ composerChatMode: { [tabId]: "people" } });
    act(() => root!.render(<Composer tabId={tabId} active onPrompt={onPrompt} />));
    const textarea = container!.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "private draft");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(showPreview);
    expect(document.activeElement?.textContent).toContain("Review feedback");
    expect(container!.textContent).toContain("[Bo · bb22]");
    expect(container!.textContent).not.toContain("Do not send the parent");
    expect(sendPromptMock).not.toHaveBeenCalled();
    const send = button("Send to agent");
    await act(async () => { send.click(); send.click(); });
    expect(sendPromptMock).toHaveBeenCalledTimes(1);
    expect(sendPromptMock).toHaveBeenCalledWith(tabId, REVIEW_PROSE, "follow_up", undefined, undefined, { reviewSelection: preview });
    expect(onPrompt).toHaveBeenCalledTimes(1);
    expect(useStore.getState().reviewLocalByTab[tabId]?.messageIds).toEqual([]);
    expect(textarea.value).toBe("private draft");
    expect(useStore.getState().composerChatMode[tabId]).toBe("people");
  });

  it("blocks changed feedback and preserves selection across failed delivery and cancel", async () => {
    act(() => root!.render(<Composer tabId={tabId} active />));
    act(showPreview);
    const thread = snapshot.threads[0]!;
    act(() => useStore.setState({ reviewsByTab: { [tabId]: {
      ...snapshot, threads: [{ ...thread, anchor: { ...thread.anchor, status: "outdated", quote: null } }],
    } } }));
    expect(container!.textContent).toContain("Outdated — original code omitted");
    expect(container!.textContent).not.toContain("+work()");
    expect(button("Send to agent").disabled).toBe(true);
    expect(sendPromptMock).not.toHaveBeenCalled();
    act(showPreview);
    sendPromptMock.mockResolvedValueOnce(false);
    await act(async () => button("Send to agent").click());
    expect(container!.textContent).toContain("Check the transcript before sending again");
    act(() => button("Cancel").click());
    expect(useStore.getState().reviewLocalByTab[tabId]).toMatchObject({ preview: null, messageIds: ["reply"] });
    expect(sendPromptMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a withdrawn annotation private in People and restores the chip on rejected annotation-only send", async () => {
    useStore.setState({ composerChatMode: { [tabId]: "people" } });
    act(() => root!.render(<Composer tabId={tabId} active />));
    const annotations = [{ quote: "private line", comment: "private feedback" }];
    act(() => useStore.getState().queueComposerAnnotations(tabId, annotations));
    await act(async () => button("Send").click());
    expect(container!.textContent).toContain("Attachments are only sent to the agent");
    expect(sendPromptMock).not.toHaveBeenCalled();
    act(() => useStore.setState({ composerChatMode: { [tabId]: "agent" } }));
    sendPromptMock.mockResolvedValueOnce(false);
    await act(async () => button("Send").click());
    expect(sendPromptMock).toHaveBeenCalledWith(tabId, "", expect.any(String), undefined, undefined, { annotations });
    expect(button("Send").disabled).toBe(false);
    await act(async () => button("Send").click());
    expect(sendPromptMock).toHaveBeenLastCalledWith(tabId, "", expect.any(String), undefined, undefined, { annotations });
  });

  it("hides owner-only menus, scopes participant file input, and shows read-only model + Owner-approved Build badge", () => {
    act(() => {
      root!.render(<Composer tabId="tab-shared" active />);
    });
    expect(container!.textContent).toContain("Claude Sonnet · medium");
    expect(container!.textContent).toContain("Owner-approved Build");
    const picker = container!.querySelector<HTMLInputElement>('input[type="file"]');
    expect(picker).not.toBeNull();
    expect(picker!.accept).toContain("image/png");
    expect(picker!.accept).not.toContain("video/mp4");
    const textarea = container!.querySelector("textarea")!;
    expect(textarea.placeholder).toBe("Message the session as Alex…");
  });

  it("shows an attached image without a markup button", () => {
    act(() => root!.render(<Composer tabId={tabId} active />));
    act(() => useStore.getState().queueComposerAttachment(tabId, { type: "image", data: "one", mimeType: "image/png" }, ""));
    expect(container!.querySelector('img[alt="Attachment 1"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="Remove attachment 1"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label^="Mark up"]')).toBeNull();
  });

  it("refuses leading slash commands inline without clearing the draft or sending", async () => {
    act(() => {
      root!.render(<Composer tabId="tab-shared" active />);
    });
    const textarea = container!.querySelector("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "/plan");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      const sendBtn = [...container!.querySelectorAll("button")].find(
        (b) => b.textContent?.trim().toLowerCase() === "send",
      );
      expect(sendBtn).toBeDefined();
      sendBtn!.click();
    });
    expect(sendPromptMock).not.toHaveBeenCalled();
    expect(container!.textContent).toContain("Slash commands are host-only in shared sessions.");
    expect(textarea.value).toBe("/plan");
  });

  it("refuses sending prompts while the session is held by the host", async () => {
    useStore.setState({
      state: backendState({
        guestSession: {
          guestId: "g-1",
          shareId: "s-1",
          tabId: "tab-shared",
          role: "participant",
          displayName: "Alex",
          hostLabel: "devbox",
        },
        projects: [
          {
            project: { path: "", name: "repo" } as never,
            sessions: [
              {
                tabId: "tab-shared",
                mode: "rpc-ui",
                live: "live",
                thinkingLevel: "medium",
                modelHold: { provider: "anthropic", modelId: "claude-sonnet", reason: "limit" },
                private: false,
                chat: false,
                pendingDialogs: [],
              } as never,
            ],
          },
        ],
      }),
    });
    act(() => {
      root!.render(<Composer tabId="tab-shared" active />);
    });
    const textarea = container!.querySelector("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "hello");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendBtn = [...container!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim().toLowerCase() === "send",
    );
    expect(sendBtn).toBeDefined();
    expect(sendBtn!.disabled).toBe(true);
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sendPromptMock).not.toHaveBeenCalled();
    expect(container!.textContent).toContain("This session is currently held by the host.");
    expect(textarea.value).toBe("hello");
  });

  it("refuses sending with an inline message when the session is unavailable", async () => {
    useStore.setState({
      state: backendState({
        guestSession: {
          guestId: "g-1",
          shareId: "s-1",
          tabId: "tab-shared",
          role: "participant",
          displayName: "Alex",
          hostLabel: "devbox",
        },
        projects: [
          {
            project: { path: "", name: "repo" } as never,
            sessions: [
              {
                tabId: "tab-shared",
                mode: "rpc-ui",
                live: "exited",
                thinkingLevel: "medium",
                modelHold: null,
                private: false,
                chat: false,
                pendingDialogs: [],
              } as never,
            ],
          },
        ],
      }),
    });
    act(() => {
      root!.render(<Composer tabId="tab-shared" active />);
    });
    const textarea = container!.querySelector("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "still here");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sendPromptMock).not.toHaveBeenCalled();
    expect(container!.textContent).toContain("This session is not accepting messages right now.");
    expect(textarea.value).toBe("still here");
  });
});

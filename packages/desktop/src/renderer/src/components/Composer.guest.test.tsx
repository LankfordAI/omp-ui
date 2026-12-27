// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backendState } from "../test/fixtures";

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

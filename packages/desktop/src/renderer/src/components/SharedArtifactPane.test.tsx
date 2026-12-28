// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SharedArtifactGrant,
  SharedArtifactSnapshot,
} from "@omp-ui/core/native-share-artifacts";
import type { OpenUiSurfaceProps } from "./OpenUiSurface";

let capturedSurfaceProps: OpenUiSurfaceProps | null = null;

vi.mock("./OpenUiSurface", () => ({
  OpenUiSurface: (props: OpenUiSurfaceProps) => {
    capturedSurfaceProps = props;
    return (
      <div data-testid="mock-openui-surface">
        <span>{props.response}</span>
        <button
          type="button"
          data-testid="trigger-edit"
          onClick={() => props.onStateUpdate?.({ $item_1: "done", $item_2: "todo" })}
        >
          Trigger edit
        </button>
      </div>
    );
  },
}));

import { h } from "../test/store-harness";
import { SharedArtifactPane } from "./SharedArtifactPane";

const ART_ID = "art_" + "a".repeat(32);
const EPOCH = "11111111-1111-4111-8111-111111111111";
const CODE_REV = "22222222-2222-4222-8222-222222222222";
const SNAP_1 = "33333333-3333-4333-8333-333333333333";

function makeGrant(overrides: Partial<SharedArtifactGrant> = {}): SharedArtifactGrant {
  return {
    shareArtifactId: ART_ID,
    tabId: "tab-1",
    title: "Sprint Board",
    format: "openui",
    managed: true,
    interactiveSupported: true,
    access: "interact",
    revisionNumber: 1,
    stateRevision: 1,
    revisionStatus: "current",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SharedArtifactSnapshot> = {}): SharedArtifactSnapshot {
  return {
    shareArtifactId: ART_ID,
    tabId: "tab-1",
    title: "Sprint Board",
    epoch: EPOCH,
    format: "openui",
    managed: true,
    interactiveSupported: true,
    unsupportedReason: null,
    access: "interact",
    code: 'root = Card([TextContent("Board")])',
    codeRevisionId: CODE_REV,
    revisionNumber: 1,
    dataSnapshotId: SNAP_1,
    stateRevision: 1,
    revisionStatus: "current",
    definition: { protocolVersion: 1, stateSchema: "{}", datasets: [] },
    state: { item_1: "todo", item_2: "todo" },
    datasets: {},
    withheldDatasetCount: 1,
    keyAttribution: {
      item_1: {
        author: { key: "guest:alice", name: "Alice", kind: "guest" },
        stateRevision: 1,
        updatedAtMs: Date.now() - 5000,
      },
    },
    recentEdits: [
      {
        stateRevision: 1,
        dataSnapshotId: SNAP_1,
        opId: null,
        author: { key: "guest:alice", name: "Alice", kind: "guest" },
        changedKeys: ["item_1"],
        removedKeys: [],
        updatedAtMs: Date.now() - 5000,
      },
    ],
    updatedAtMs: Date.now() - 5000,
    ...overrides,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("SharedArtifactPane", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    capturedSurfaceProps = null;
    h.useStore.setState({
      sharedArtifactGrantsByTab: {},
      sharedArtifactOwnerGrantsByTab: {},
      sharedArtifactById: {},
      sharedArtifactLocalById: {},
      sharedArtifactPaneOpenByTab: {},
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("mounts lazy OpenUiSurface interactively, passes onContinueConversation=undefined, and submits patches", async () => {
    h.mockBackend.sharedArtifactList.mockResolvedValue([makeGrant()]);
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot());
    h.mockBackend.sharedArtifactPatchState.mockResolvedValue({
      status: "accepted",
      opId: "op-1",
      idempotent: false,
      epoch: EPOCH,
      codeRevisionId: CODE_REV,
      dataSnapshotId: "44444444-4444-4444-8444-444444444444",
      stateRevision: 2,
      state: { item_1: "done", item_2: "todo" },
      keyAttribution: {},
      edit: null,
    });

    await act(async () => {
      root.render(<SharedArtifactPane tabId="tab-1" />);
    });
    await flush();

    expect(container.querySelector('[data-testid="mock-openui-surface"]')).not.toBeNull();
    expect(capturedSurfaceProps?.onContinueConversation).toBeUndefined();
    expect(container.textContent).toContain("Interactive");
    expect(container.textContent).toContain("1 dataset withheld by owner");
    expect(container.textContent).toContain("Updated by Alice");

    const btn = container.querySelector<HTMLButtonElement>('[data-testid="trigger-edit"]')!;
    await act(async () => {
      btn.click();
    });
    await flush();
    expect(h.mockBackend.sharedArtifactPatchState).toHaveBeenCalledTimes(1);
  });

  it("blocks mutations for View-only collaborators and shows read-only posture", async () => {
    h.mockBackend.sharedArtifactList.mockResolvedValue([makeGrant({ access: "view" })]);
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot({ access: "view" }));

    await act(async () => {
      root.render(<SharedArtifactPane tabId="tab-1" />);
    });
    await flush();

    expect(container.textContent).toContain("View-only");
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="trigger-edit"]')!;
    await act(async () => {
      btn.click();
    });
    await flush();
    expect(h.mockBackend.sharedArtifactPatchState).not.toHaveBeenCalled();
    expect(container.textContent).toContain("View-only — you cannot edit");
  });

  it("renders HTML artifacts strictly script-free (sandbox='') with ADR-0082 notice and live state table", async () => {
    h.mockBackend.sharedArtifactList.mockResolvedValue([
      makeGrant({ format: "html", interactiveSupported: false, access: "view" }),
    ]);
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(
      makeSnapshot({
        format: "html",
        interactiveSupported: false,
        access: "view",
        code: "<main>Hello HTML</main><script>alert(1)</script>",
        unsupportedReason:
          "Static HTML preview in shared browsers (scripts disabled per ADR-0082; owner edits stream read-only state updates).",
      }),
    );

    await act(async () => {
      root.render(<SharedArtifactPane tabId="tab-1" />);
    });
    await flush();

    const iframe = container.querySelector("iframe")!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("");
    expect(iframe.getAttribute("srcdoc")).toContain("script-src 'none'");
    expect(container.textContent).toContain("ADR-0082");
    expect(container.textContent).toContain("Live accepted state");
    expect(container.textContent).toContain("item_1");
  });

  it("renders conflict banner with Keep accepted and Apply mine controls, incompatible revision banner, and revocation clear", async () => {
    h.mockBackend.sharedArtifactList.mockResolvedValue([makeGrant()]);
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot());
    h.mockBackend.sharedArtifactPatchState.mockResolvedValueOnce({
      status: "conflict",
      opId: "op-c",
      conflicts: [
        {
          key: "item_1",
          expected: { present: true, value: "todo" },
          current: { present: true, value: "accepted-val" },
          proposed: { present: true, value: "done" },
          lastAuthor: { key: "guest:bob", name: "Bob", kind: "guest" },
          updatedAtMs: Date.now(),
        },
      ],
      snapshot: makeSnapshot({ state: { item_1: "accepted-val", item_2: "todo" }, stateRevision: 2 }),
    });

    await act(async () => {
      root.render(<SharedArtifactPane tabId="tab-1" />);
    });
    await flush();

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="trigger-edit"]')!;
    await act(async () => {
      trigger.click();
    });
    await flush();

    expect(container.textContent).toContain("Concurrent edit conflict");
    expect(container.textContent).toContain("accepted by Bob");
    const buttons = Array.from(container.querySelectorAll("button"));
    const keepBtn = buttons.find((b) => b.textContent === "Keep accepted")!;
    const applyMineBtn = buttons.find((b) => b.textContent === "Apply mine over accepted")!;
    expect(keepBtn).toBeDefined();
    expect(applyMineBtn).toBeDefined();

    await act(async () => {
      keepBtn.click();
    });
    await flush();
    expect(container.textContent).not.toContain("Concurrent edit conflict");

    // Incompatible revision banner
    await act(async () => {
      h.useStore.setState({
        sharedArtifactById: {
          [ART_ID]: makeSnapshot({ revisionStatus: "incompatible", latestRevisionNumber: 2 }),
        },
      });
    });
    await flush();
    expect(container.textContent).toContain("Paused (incompatible revision)");

    // Revocation clears the surface and shows explicit alert
    await act(async () => {
      h.useStore.getState().handleSharedArtifactRevoked("tab-1", ART_ID, "artifact-access-revoked");
    });
    await flush();
    expect(container.textContent).toContain("Access revoked");
    expect(container.querySelector('[data-testid="mock-openui-surface"]')).toBeNull();
  });
});

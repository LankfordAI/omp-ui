// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { OpenUiSurfaceProps } from "../OpenUiSurface";

let capturedSurfaceProps: OpenUiSurfaceProps | null = null;

vi.mock("../OpenUiSurface", () => ({
  OpenUiSurface: (props: OpenUiSurfaceProps) => {
    capturedSurfaceProps = props;
    return <div data-testid="mock-openui-surface">{props.response}</div>;
  },
}));

const patchUserStateMock = vi.fn();
const invalidateArtifactLibraryMock = vi.fn();

vi.mock("../../backend", () => ({
  backend: {
    artifactPatchUserState: (...args: unknown[]) => patchUserStateMock(...args),
  },
  displayMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

vi.mock("../../store", () => ({
  useStore: {
    getState: () => ({
      invalidateArtifactLibrary: invalidateArtifactLibraryMock,
    }),
  },
}));

import { OpenUiArtifactSurface } from "./OpenUiArtifactSurface";

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("OpenUiArtifactSurface", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    capturedSurfaceProps = null;
    patchUserStateMock.mockReset();
    invalidateArtifactLibraryMock.mockReset();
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

  it("renders natively without <webview> even when window.ompArtifactHost is undefined (remote Web/Android parity)", async () => {
    expect((window as unknown as Record<string, unknown>).ompArtifactHost).toBeUndefined();
    await act(async () => {
      root.render(
        <OpenUiArtifactSurface
          source={{
            artifactId: "10000000-0000-4000-8000-000000000001",
            codeRevisionId: "10000000-0000-4000-8000-000000000002",
            dataSnapshotId: "10000000-0000-4000-8000-000000000003",
          }}
          ui='root = Card([CardHeader("Metrics")])'
          managed={true}
          historical={false}
          stateRevision={0}
          userState={{ filter: "open" }}
          datasets={{ metrics: [{ name: "CPU", value: 42 }] }}
        />,
      );
    });
    await flushMicrotasks();

    const surface = container.querySelector('[data-testid="mock-openui-surface"]');
    expect(surface?.textContent).toContain('CardHeader("Metrics")');
    expect(container.querySelector("webview")).toBeNull();
    expect(capturedSurfaceProps?.initialState).toEqual({ $filter: "open" });
    expect(capturedSurfaceProps?.toolProvider).not.toBeNull();
    expect(await capturedSurfaceProps!.toolProvider!.metrics!({})).toEqual([{ name: "CPU", value: 42 }]);
  });

  it("serializes and coalesces rapid CAS state saves using updated snapshotId and stateRevision", async () => {
    const first = Promise.withResolvers<{ currentDataSnapshotId: string }>();
    const secondPromise = Promise.resolve({ currentDataSnapshotId: "10000000-0000-4000-8000-000000000005" });

    patchUserStateMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(secondPromise);

    await act(async () => {
      root.render(
        <OpenUiArtifactSurface
          source={{
            artifactId: "10000000-0000-4000-8000-000000000001",
            codeRevisionId: "10000000-0000-4000-8000-000000000002",
            dataSnapshotId: "10000000-0000-4000-8000-000000000003",
          }}
          ui='root = Card([CardHeader("Interactive")])'
          managed={true}
          historical={false}
          stateRevision={0}
          userState={{ filter: "open" }}
          datasets={{}}
        />,
      );
    });
    await flushMicrotasks();

    expect(capturedSurfaceProps?.onStateUpdate).toBeDefined();

    // Fire 3 rapid updates while the first save is still in flight
    act(() => {
      capturedSurfaceProps!.onStateUpdate!({ $filter: "a" });
      capturedSurfaceProps!.onStateUpdate!({ $filter: "ab" });
      capturedSurfaceProps!.onStateUpdate!({ $filter: "abc" });
    });

    // Only the first RPC should be in flight
    expect(patchUserStateMock).toHaveBeenCalledTimes(1);
    expect(patchUserStateMock).toHaveBeenNthCalledWith(1, {
      artifactId: "10000000-0000-4000-8000-000000000001",
      expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002",
      expectedDataSnapshotId: "10000000-0000-4000-8000-000000000003",
      expectedStateRevision: 0,
      set: { filter: "a" },
    });

    // Resolve first save -> should flush coalesced final state ("abc") with updated snapshotId & rev 1
    first.resolve({ currentDataSnapshotId: "10000000-0000-4000-8000-000000000004" });
    await flushMicrotasks();

    expect(patchUserStateMock).toHaveBeenCalledTimes(2);
    expect(patchUserStateMock).toHaveBeenNthCalledWith(2, {
      artifactId: "10000000-0000-4000-8000-000000000001",
      expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002",
      expectedDataSnapshotId: "10000000-0000-4000-8000-000000000004",
      expectedStateRevision: 1,
      set: { filter: "abc" },
    });
  });
});

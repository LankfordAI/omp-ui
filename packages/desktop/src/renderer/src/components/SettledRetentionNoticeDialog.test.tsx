// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTLED_RETENTION_DAY_MS } from "@omp-ui/core/settled-retention-constants";
import { backendState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const backendMock = {
  getState: vi.fn(),
  rpcSend: vi.fn(),
  setSettledRetentionDays: vi.fn(async () => {}),
  setSettledRetentionNoticeSeen: vi.fn(async () => {}),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onSessionHibernated: vi.fn(),
  onSessionsAutoSettled: vi.fn(),
  onFocusSession: vi.fn(),
  onFocusRoutine: vi.fn(),
  onShellData: vi.fn(),
  onShellExit: vi.fn(),
  onBrowserPaneFrame: vi.fn(),
  onBrowserPaneState: vi.fn(),
  onRpcFrame: vi.fn(),
  onAppUpdateState: vi.fn(),
  onGpuProcessCrashed: vi.fn(() => () => {}),
  onOmpUpdateState: vi.fn(),
  onRemoteState: vi.fn(),
  getWebhooksState: vi.fn(async () => ({ enabled: false, credentialStore: false, webhooks: [], deliveries: [] })),
  onWebhooksState: vi.fn(),
  onRoutinesState: vi.fn(),
  onRemoteRoutinesState: vi.fn(),
  onSwarmEvent: vi.fn(),
  onRemoteSwarmEvent: vi.fn(),
  listSwarmActivity: vi.fn(async () => []),
  steerSwarm: vi.fn(async () => {}),
  getMcpEndpointState: vi.fn(async () => ({ enabled: false, clients: [], calls: [] })),
  onMcpEndpointState: vi.fn(),
  onProviderOAuthState: vi.fn(),
  onStateChanged: vi.fn(),
  onBranchChanged: vi.fn(),
  tabViewed: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { SettledRetentionNoticeDialog } = await import("./SettledRetentionNoticeDialog");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function renderDialog() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<SettledRetentionNoticeDialog />);
  });
}

function buttonByText(label: string): HTMLButtonElement {
  const match = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
    (btn) => btn.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Button "${label}" not found`);
  return match;
}

beforeEach(() => {
  backendMock.setSettledRetentionDays.mockClear();
  backendMock.setSettledRetentionNoticeSeen.mockClear();
  const graceFloorMs = Date.parse("2026-12-10T12:00:00.000Z");
  useStore.setState({
    settledRetentionNoticeOpen: true,
    settingsPage: null,
    settingsTarget: null,
    state: backendState({
      settledRetentionDays: 30,
      settledRetentionGraceFloorMs: graceFloorMs,
      settledRetentionNoticeSeen: false,
    }),
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
});

describe("SettledRetentionNoticeDialog", () => {
  it("renders the policy summary and grace-period date and dismisses on Got it", () => {
    renderDialog();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Settled sessions now auto-prune");
    expect(text).toContain("30 days");
    const expectedDate = new Date(
      Date.parse("2026-12-10T12:00:00.000Z") + 30 * SETTLED_RETENTION_DAY_MS,
    ).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    expect(text).toContain(expectedDate);

    act(() => {
      buttonByText("Got it").click();
    });

    expect(useStore.getState().settledRetentionNoticeOpen).toBe(false);
    expect(backendMock.setSettledRetentionNoticeSeen).toHaveBeenCalledWith(true);
    expect(backendMock.setSettledRetentionDays).not.toHaveBeenCalled();
  });

  it("turns auto-prune off and marks the notice seen on Turn off", () => {
    renderDialog();
    act(() => {
      buttonByText("Turn off").click();
    });

    expect(useStore.getState().settledRetentionNoticeOpen).toBe(false);
    expect(backendMock.setSettledRetentionDays).toHaveBeenCalledWith(null);
    expect(backendMock.setSettledRetentionNoticeSeen).toHaveBeenCalledWith(true);
  });

  it("dismisses and deep-links to Settings -> Sessions -> Lifecycle -> settled-retention on Open settings", () => {
    renderDialog();
    act(() => {
      buttonByText("Open settings").click();
    });

    expect(useStore.getState().settledRetentionNoticeOpen).toBe(false);
    expect(backendMock.setSettledRetentionNoticeSeen).toHaveBeenCalledWith(true);
    expect(useStore.getState().settingsTarget).toMatchObject({
      scope: "global",
      domain: "sessions",
      subTab: "lifecycle",
      focusKey: "settled-retention",
    });
  });
});

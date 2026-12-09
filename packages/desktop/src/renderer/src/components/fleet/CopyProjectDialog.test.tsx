// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FleetMachine, FleetHostReport } from "@omp-ui/core/fleet";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const backendMock = {
  getState: vi.fn(),
  onStateChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
  fleetMachines: vi.fn(async (): Promise<FleetMachine[]> => []),
  fleetProjectCopyPreview: vi.fn(async () => ({
    remote: "https" as const,
    files: [],
    skipped: [],
  })),
};
Object.assign(window, { ompBackend: backendMock });

// store.ts → ./backend captures the preload bridge at module load, so the
// mock must be installed before either module loads — a static import cannot
// express this ordering.
const { useStore } = await import("../../store");
const { CopyProjectDialog } = await import("./CopyProjectDialog");

let root: Root | null = null;

function report(patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    instanceId: "inst",
    label: "host",
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.25,
    totalMemoryBytes: 16,
    availableMemoryBytes: 8,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: 0,
    projects: [],
    user: null,
    projectRoots: null,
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
    ...patch,
  };
}

function machine(patch: Partial<FleetMachine> & { key: string }): FleetMachine {
  return {
    nickname: null,
    status: "ready",
    error: null,
    preference: "normal",
    report: report(),
    receivedAt: 0,
    address: null,
    sshReachable: null,
    maintenance: null,
    ...patch,
  };
}

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <CopyProjectDialog projectCwd="/work/app" name="App" />,
    ),
  );
}


afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("CopyProjectDialog member eligibility", () => {
  it("marks ready members with project roots as eligible without any rung gate", async () => {
    backendMock.fleetMachines.mockResolvedValue([
      machine({ key: "inst-a", nickname: "box-a", report: report({ projectRoots: ["/srv/repos"] }) }),
    ]);
    useStore.setState({ state: backendState(), copyProjectDialog: { projectCwd: "/work/app", name: "App" } });
    render();
    await act(async () => {});
    const radio = document.body.querySelector<HTMLInputElement>('[data-machine="inst-a"]')!;
    const row = radio.closest("li")!;
    expect(radio.disabled).toBe(false);
    expect(row.textContent).toContain("Into /srv/repos");
  });

  it("blocks members that declare no fleet project roots or are not connected", async () => {
    backendMock.fleetMachines.mockResolvedValue([
      machine({ key: "inst-empty", nickname: "empty-box", report: report({ projectRoots: [] }) }),
      machine({ key: "inst-off", nickname: "off-box", status: "unreachable", report: null }),
    ]);
    useStore.setState({ state: backendState(), copyProjectDialog: { projectCwd: "/work/app", name: "App" } });
    render();
    await act(async () => {});
    const emptyRadio = document.body.querySelector<HTMLInputElement>('[data-machine="inst-empty"]')!;
    expect(emptyRadio.disabled).toBe(true);
    expect(emptyRadio.closest("li")!.textContent).toContain("Declares no fleet project roots");

    const offRadio = document.body.querySelector<HTMLInputElement>('[data-machine="inst-off"]')!;
    expect(offRadio.disabled).toBe(true);
    expect(offRadio.closest("li")!.textContent).toContain("Not connected");
  });
});

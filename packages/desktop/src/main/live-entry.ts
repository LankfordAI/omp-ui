import { randomUUID } from "node:crypto";
import type { HostToolOptions } from "@omp-ui/core/host-bridge";
import type {
  CapabilitySnapshot,
  SessionToolAccess,
  ModelHold,
  OwnedSessionRecord,
  PtyHandle,
  RpcClient,
  RpcFrame,
  SessionCouncilStatus,
} from "@omp-ui/core";

const NOOP_DETACH_PTY_DATA = (): void => {};

/** Ceiling on turn/wake frames parked in `RpcLiveEntry.preReadyCommands` before protocol readiness (#1889 follow-up). */
export const MAX_PRE_READY_COMMANDS = 4096;

export interface LiveEntryBase {
  record: OwnedSessionRecord;
  /** Suppresses this process's exit — set for a mode-switch kill, a delete, a hibernation, and the quit-time killAll. */
  suppressExit?: boolean;
  /** Resolves once the child's exit has been observed. */
  readonly exited: Promise<void>;
  /** Resolver for `exited`, called from the exit handler. */
  readonly markExited: () => void;
  /** Epoch ms this live process incarnation started. */
  readonly startedAtMs: number;
}

export interface PtyLiveEntry extends LiveEntryBase {
  readonly kind: "pty";
  readonly pty: PtyHandle;
  /** Detaches the pty:data listener — a killed process must not write into its successor. */
  detachPtyData: () => void;
}

export interface RpcLiveEntry extends LiveEntryBase {
  readonly kind: "rpc-ui";
  rpc: RpcClient | null;
  /** Main-issued draft provenance identity, never an OMP answer correlation id. */
  readonly runtimeKey: string;
  /** Includes the provisional ID before omp writes its first transcript. */
  observedSessionId?: string;
  /** Resolved working directory (`record.worktree?.path ?? record.projectCwd`) this process launched in. */
  readonly launchedCwd: string;
  /** Captured registration membership; hot updates change only artifacts. */
  hostToolOptions: HostToolOptions | null;
  hostToolsReady: boolean;
  artifactHostToolsEpoch: number;
  artifactAuthoringError: string | null;
  /**
   * This process's session/project-tool capability, captured on its actual
   * protocol-ready rail. Hot artifact updates retain this membership rather
   * than re-deriving it.
   */
  sessionToolAccess: SessionToolAccess;
  /**
   * This process's project-tool capability (`omp-ui_project_list`, `omp-ui_project_add`),
   * captured on its actual protocol-ready rail (#1740).
   */
  projectToolAccess: SessionToolAccess;
  /**
   * Whether this process registered the 6 remote fleet host tools
   * (`omp-ui_fleet_*`), captured on its actual protocol-ready rail (#1629).
   */
  fleetHostToolsRegistered: boolean;
  /** Latest capability snapshot the bridge published; null until the first valid frame. */
  capabilities: CapabilitySnapshot | null;
  /** True when this spawn successfully wrote (and armed) the capabilities bridge. */
  capabilitiesBridgeLoaded: boolean;
  /** Council initialization captured for this process, never re-derived from current Settings. */
  councilStatus: SessionCouncilStatus;
  /** False when plan mode could not be installed for this process. */
  planBridgeLoaded: boolean;
  /** True when omp ≥ 19.8.3 drives plan mode natively; the plan bridge is skipped. */
  nativePlan: boolean;
  /** False when advisor accounting could not be installed for this process. */
  advisorStatsBridgeLoaded: boolean;
  /** True when this spawn minted the browser pane's bridge endpoint and armed the extension (#519). */
  browserPaneArmed: boolean;
  /** Resolved vault write target captured at spawn for standing pointer & omp-ui://guide/vault (#1656). */
  knowledgeVaultWrite: { vault: string; both: boolean } | null;
  /** Set when this spawn booted unpinned because the pinned model's endpoint did not answer (#932); cleared by a successful set_model. */
  modelHold: ModelHold | null;
  /** Ids of set_model commands sent while held; a successful response to one lifts the hold. */
  readonly modelHoldPicks: Set<string>;
  /** True when this spawn wrote the fleet-wake bridge (ADR-0069). */
  fleetWakeBridgeLoaded: boolean;
  /** Wake ids already armed on this process; each staged wake is handed over once per process. */
  readonly fleetWakeSent: Set<string>;
  /** Latest active `provider/id` model observed on this process's RPC stream (#1329); null until observed. */
  activeModel: string | null;
  /** Canonical key of disabled MCP servers captured at spawn time (issue #1567). */
  launchedMcpDisabledKey: string;
  /** True once `commandsAtReady` has resolved the boot rail for this process incarnation. */
  commandRailStarted: boolean;
  /** Turn/wake commands sent via `rpcSend` before `commandsAtReady`; drained after `#pendingResumeCommands`. */
  readonly preReadyCommands: RpcFrame[];
  /** True once `preReadyCommands` has overflowed and emitted its one warning for this incarnation. */
  preReadyOverflowWarned: boolean;
}

export type LiveEntry = PtyLiveEntry | RpcLiveEntry;

function createLiveEntryBase(record: OwnedSessionRecord): LiveEntryBase {
  // Executor form (not Promise.withResolvers): the node tsconfig lib is
  // ES2022, same convention as advisor-stats-live.test.ts.
  let markExited = (): void => {};
  const exited = new Promise<void>((resolve) => {
    markExited = () => resolve();
  });
  return { record, startedAtMs: Date.now(), exited, markExited };
}

export function createPtyLiveEntry(
  record: OwnedSessionRecord,
  pty: PtyHandle,
): PtyLiveEntry {
  return {
    ...createLiveEntryBase(record),
    kind: "pty",
    pty,
    detachPtyData: NOOP_DETACH_PTY_DATA,
  };
}

export function wirePtyData(
  entry: PtyLiveEntry,
  pty: PtyHandle,
  send: (data: Buffer) => void,
): void {
  entry.detachPtyData = pty.onData(send);
}

export function createRpcLiveEntry(
  record: OwnedSessionRecord,
  sessionToolAccess: SessionToolAccess,
  fleetHostToolsRegistered = false,
  projectToolAccess: SessionToolAccess = sessionToolAccess,
): RpcLiveEntry {
  return {
    ...createLiveEntryBase(record),
    kind: "rpc-ui",
    rpc: null,
    runtimeKey: randomUUID(),
    launchedCwd: record.worktree?.path ?? record.projectCwd,
    hostToolOptions: null,
    hostToolsReady: false,
    artifactHostToolsEpoch: -1,
    artifactAuthoringError: null,
    sessionToolAccess,
    projectToolAccess,
    fleetHostToolsRegistered,
    capabilities: null,
    capabilitiesBridgeLoaded: false,
    councilStatus: { status: "starting" },
    planBridgeLoaded: false,
    nativePlan: false,
    advisorStatsBridgeLoaded: false,
    browserPaneArmed: false,
    knowledgeVaultWrite: null,
    modelHold: null,
    modelHoldPicks: new Set(),
    fleetWakeBridgeLoaded: false,
    fleetWakeSent: new Set(),
    activeModel: null,
    launchedMcpDisabledKey: "",
    commandRailStarted: false,
    preReadyCommands: [],
    preReadyOverflowWarned: false,
  };
}

export function wireRpc(entry: RpcLiveEntry, rpc: RpcClient): void {
  if (entry.rpc !== null) throw new Error("rpc live entry is already wired");
  entry.rpc = rpc;
}

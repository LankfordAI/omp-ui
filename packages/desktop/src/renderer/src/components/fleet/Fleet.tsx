import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SessionSummary } from "@omp-ui/core/types";
import {
  fleetAppUpdateAvailable,
  fleetOsLabel,
  LOCAL_MACHINE_KEY,
  PLACEMENT_PREFERENCES,
  type FleetAuditEntry,
  type FleetHostGpu,
  type FleetMachine,
  type FleetMachineStatus,
  type FleetMaintenanceRecord,
  type FleetPackageManager,
  type FleetPendingDispatch,
  type FleetUpdateAllMember,
  type FleetUpdateAllRun,
  type FleetUpdateAllStep,
  type PlacementPreference,
} from "@omp-ui/core/fleet";
import { backendFor } from "../../backend";
import { formatDuration } from "../../lib/duration";
import { formatCost, shortModelLabel } from "../../lib/format";
import { diffCounts, parseBranchDiff } from "@omp-ui/core/diff-rows";
import { startVisibleInterval } from "../../lib/visible-interval";
import { deriveSidebarSessionState, useStore, type SidebarSessionState } from "../../store";
import { SESSION_FACE } from "../SessionRow";
import { Button, ChoiceCapsule, Chip, Dot, IconButton, IconClose, IconRefresh, Label, type Tone } from "../ui";
import { FleetUpdateDialog, type FleetUpdateConfirmRequest } from "./FleetUpdateDialog";
import { ProviderKeyRolloutDialog } from "./ProviderKeyRolloutDialog";
import { AddMachineDialog } from "./AddMachineDialog";

/**
 * The Fleet view (CONTEXT.md "Fleet", issue #899): this app and every joined
 * remote instance as places new work can start. It takes the main pane in
 * place of the tabs, exactly like the Stats view, and polls the machine read
 * while open. Placement and the unresolved list are main's; this surface
 * reads them and forwards the user's choices.
 */

const FLEET_POLL_MS = 5_000;

const STATUS_FACE: Record<FleetMachineStatus, { tone: Tone; label: string }> = {
  ready: { tone: "signal", label: "Ready" },
  unsupported: { tone: "copper", label: "Needs an omp-ui update" },
  unreachable: { tone: "rose", label: "Not connected" },
  error: { tone: "rose", label: "Did not answer" },
};

const PREFERENCE_LABEL: Record<PlacementPreference, string> = {
  prefer: "Prefer",
  normal: "Normal",
  less: "Less often",
  manual: "Manual only",
};

/** Columns and rows a fleet terminal opens at before its view fits itself (issue #991). */
const TERMINAL_OPEN_COLS = 120;
const TERMINAL_OPEN_ROWS = 32;

const AUDIT_ACTION_LABEL: Record<FleetAuditEntry["action"], string> = {
  exec: "Exec",
  manage: "Manage",
  "grant-raise": "Grant raise",
  "grant-set": "Grant set",
  "exec-detached": "Detached exec",
  keys: "Provider keys",
  update: "Update",
  send: "Send",
  finish: "Finish",
  stop: "Stop",
  settle: "Settle",
  terminal: "Terminal",
};

/** One dispatched session wherever it lives: this app's registry or a joined instance's. */
interface FleetRow {
  summary: SessionSummary & { fleet: NonNullable<SessionSummary["fleet"]> };
  /** Null for this app. */
  nickname: string | null;
  /** Null for this app; joined remote instance id otherwise. */
  instanceId: string | null;
  /** True for this app or a joined remote instance; false when disconnected/unreachable. */
  instanceOnline: boolean;
  /** Repository key of the project group containing this session; null when unknown. */
  repositoryKey: string | null;
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line-soft px-3 py-2.5 last:border-b-0">
      <div className="mb-1.5 flex items-center gap-2">
        <Label className="min-w-0 flex-1 truncate">{title}</Label>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------- machines */

/** The OS chip's hover text (#905): each manager by name, off-PATH ones with their absolute path. */
function packageManagersTitle(managers: FleetPackageManager[] | null): string {
  if (managers === null) return "Package managers not reported (update omp-ui on this machine)";
  if (managers.length === 0) return "No package manager found";
  return `Package managers: ${managers.map((m) => (m.onPath ? m.name : `${m.name} (${m.path})`)).join(", ")}`;
}

/** The omp chip's hover text (ADR-0066): the managed path, plus how it was chosen. */
function ompChipTitle(report: NonNullable<FleetMachine["report"]>): string {
  if (report.ompVersion === null && report.ompPath === null) return "omp is not installed on this machine";
  const path = report.ompPath ?? "";
  return report.ompPinned ? `${path} · pinned by OMP_UI_OMP_PATH` : `${path}`;
}

/** Compact GPU chip label: name plus rounded VRAM in GB when reported. */
function gpuChipLabel(gpu: FleetHostGpu): string {
  return gpu.vramMb !== null && gpu.vramMb > 0
    ? `${gpu.name} (${Math.round(gpu.vramMb / 1024)} GB)`
    : gpu.name;
}

/**
 * The last Fleet maintenance this controller started on the member (ADR-0066):
 * dispatcher-side bookkeeping over the member's own job record, refreshed by
 * the machines poll while a job runs.
 */
function MaintenanceChip({ record }: { record: FleetMaintenanceRecord }) {
  if (record.state === "running") {
    return (
      <span data-maintenance="running">
        <Chip tone="copper">
          {`Updating ${record.target}…${record.progress === null ? "" : ` ${record.progress}%`}`}
        </Chip>
      </span>
    );
  }
  if (record.state === "succeeded") {
    // omp details read `omp <from> → <to> at <path>`; the tail is the news.
    const tail = record.detail?.split("\u2192 ").pop() ?? null;
    return (
      <span data-maintenance="succeeded">
        <Chip tone="signal" title={record.detail ?? undefined}>
          {record.target === "omp"
            ? `omp → ${tail ?? ""}`
            : "update staged"}
        </Chip>
      </span>
    );
  }
  if (record.state === "failed") {
    return (
      <span data-maintenance="failed">
        <Chip tone="rose" truncate title={record.detail ?? undefined}>
          {`Failed: ${record.detail ?? ""}`}
        </Chip>
      </span>
    );
  }
  return (
    <span data-maintenance="revoked">
      <Chip tone="neutral" title="Full control was lost on this machine before the update committed, so nothing was replaced.">
        Revoked
      </Chip>
    </span>
  );
}

function MachineRow({
  machine,
  onRollout,
  onUpdate,
}: {
  machine: FleetMachine;
  onRollout: (machine: FleetMachine) => void;
  onUpdate: (machine: FleetMachine) => void;
}) {
  const setFleetPlacement = useStore((s) => s.setFleetPlacement);
  const openFleetTerminal = useStore((s) => s.openFleetTerminal);
  const openSettings = useStore((s) => s.openSettings);
  const name = machine.nickname ?? "This computer";
  const face = STATUS_FACE[machine.status];
  const report = machine.report;
  // ADR-0066: the maintenance chip reads the last job we started here, if any.
  const maintenance = machine.maintenance;
  const capabilities = report?.capabilities ?? null;
  const gpus = capabilities?.gpus ?? [];
  const machineTags = capabilities?.tags ?? [];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-xs" data-machine-key={machine.key}>
      <span className="flex min-w-0 items-center gap-1.5">
        <Dot tone={face.tone} title={face.label} />
        <span className="truncate text-xs text-ink">{name}</span>
        {report !== null && <Chip mono>{`omp-ui ${report.version}`}</Chip>}
        {report !== null && report.packageFormat === "container" && (
          <Chip title="Running in a container image; update by pulling and redeploying the image.">Container</Chip>
        )}
        {/* ADR-0066: what each member runs, so skew is visible before dispatching to it. */}
        {report !== null && (report.ompVersion !== null || report.ompPath === null) && (
          <Chip mono title={ompChipTitle(report)}>
            {report.ompVersion === null
              ? "omp not installed"
              : `omp ${report.ompVersion}`}
          </Chip>
        )}
        {report !== null && report.ompBelowMinimum && (
          <Chip tone="rose" title="This omp is older than the minimum omp-ui requires; update it before sending work here.">
            Below the floor
          </Chip>
        )}
        {report !== null &&
          (report.appUpdateStaged ? (
            <Chip title={`An omp-ui update is staged on ${name}; it installs the next time that app quits.`}>
              Update staged
            </Chip>
          ) : (
            fleetAppUpdateAvailable(report.version, report.appLatestVersion) && (
              <Chip title={`${report.appLatestVersion ?? ""} is published for this machine; stage it from Update versions…`}>
                omp-ui update available
              </Chip>
            )
          ))}
        {maintenance !== null && <MaintenanceChip record={maintenance} />}
        {/* #904: where an agent's own ssh reaches this member, and whether port 22 answered. */}
        {machine.address !== null && (
          <span data-ssh-reachable={String(machine.sshReachable)} className="min-w-0">
            <Chip
              mono
              truncate
              tone={machine.sshReachable === true ? "signal" : machine.sshReachable === false ? "rose" : "neutral"}
              title={machine.sshReachable === true ? `SSH port 22 answers on ${machine.address}` : machine.sshReachable === false ? `SSH port 22 did not answer on ${machine.address}` : `SSH not checked: ${machine.address} is not connected`}
            >
              {`ssh ${report?.user ? `${report.user}@${machine.address}` : machine.address}`}
            </Chip>
          </span>
        )}
        {/* #905: the member's OS; hover names the package managers found on it. */}
        {report !== null && report.os !== null && (
          <span data-machine-os className="min-w-0">
            <Chip truncate title={packageManagersTitle(report.packageManagers)}>
              {fleetOsLabel(report.os)}
            </Chip>
          </span>
        )}
        {gpus.length > 0 && (
          <span data-machine-gpu className="min-w-0">
            <Chip
              mono
              truncate
              title={gpus.map(gpuChipLabel).join(", ")}
            >
              {gpus.length === 1 ? gpuChipLabel(gpus[0]!) : `${gpuChipLabel(gpus[0]!)} +${gpus.length - 1}`}
            </Chip>
          </span>
        )}
        {machineTags.map((tag) => (
          <span key={tag} data-machine-tag={tag} className="min-w-0">
            <Chip mono truncate title={`Machine tag: ${tag}`}>
              {`#${tag}`}
            </Chip>
          </span>
        ))}
      </span>
      <span className="min-w-0 flex-1 truncate text-ink-mid">
        {machine.status === "unsupported" ? (
          `Update omp-ui on ${name} to use Fleet`
        ) : machine.status !== "ready" || report === null ? (
          <span className="text-rose" title={machine.error ?? face.label}>{machine.error ?? face.label}</span>
        ) : (
          <>
            <span className="font-mono tabular-nums">
              {report.cpuUtilization === null
                ? "CPU unknown"
                : `CPU ${Math.round(report.cpuUtilization * 100)}%`}
              {report.totalMemoryBytes > 0 &&
                ` · ${`${Math.round((report.availableMemoryBytes / report.totalMemoryBytes) * 100)}% memory free`}`}
            </span>
            <span className="ml-3">
              {`${report.liveSessions} live sessions · ${report.runningTurns} running turns`}
            </span>
          </>
        )}
      </span>
      {machine.key !== LOCAL_MACHINE_KEY && machine.status === "ready" && (
        <>
          <Button
            size="xs"
            variant="ghost"
            title={`Open a login shell on ${name}; closing the terminal ends it`}
            onClick={() => void openFleetTerminal(machine.key, TERMINAL_OPEN_COLS, TERMINAL_OPEN_ROWS)}
          >
            Terminal
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onRollout(machine)}
          >
            Roll out keys
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={report?.packageFormat === "container"}
            title={
              report?.packageFormat === "container"
                ? "Containerized member — pull and redeploy the container image to update omp-ui or omp"
                : undefined
            }
            onClick={() => onUpdate(machine)}
          >
            Update versions…
          </Button>
        </>
      )}
      {machine.key !== LOCAL_MACHINE_KEY && machine.status !== "ready" && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => openSettings("remote-instances")}
        >
          Settings
        </Button>
      )}
      <ChoiceCapsule
        label={`Placement preference for ${name}`}
        value={machine.preference}
        options={PLACEMENT_PREFERENCES.map((pref) => ({ value: pref, label: PREFERENCE_LABEL[pref] }))}
        onChange={(pref) => void setFleetPlacement(machine.key, pref)}
        className="text-xs"
      />
    </li>
  );
}

/* ----------------------------------------------------------- update all */

const UPDATE_ALL_FACE: Record<FleetUpdateAllMember["state"], { tone: Tone; label: string }> = {
  queued: { tone: "neutral", label: "Queued" },
  running: { tone: "copper", label: "Updating…" },
  done: { tone: "signal", label: "Done" },
  skipped: { tone: "neutral", label: "Skipped" },
  failed: { tone: "rose", label: "Failed" },
};

/** One step's outcome as the row's chip text and tone. */
function UpdateAllStepChip({ product, step }: { product: "omp" | "omp-ui"; step: FleetUpdateAllStep }) {
  const tone: Tone = step.kind === "updated" ? "signal" : step.kind === "failed" ? "rose" : "neutral";
  const text =
    step.kind === "current"
      ? `${product} ${step.version ?? ""} current`
      : step.kind === "updated"
        ? product === "omp" ? `${product} → ${step.version ?? ""}` : `${product} ${step.version ?? ""} at next quit`
        : step.kind === "skipped"
          ? `${product} skipped`
          : `${product} failed`;
  const title = step.kind === "skipped" || step.kind === "failed" ? step.reason : step.kind === "updated" ? (step.detail ?? undefined) : undefined;
  return (
    <span data-update-all-step={product} data-step-kind={step.kind} className="min-w-0">
      <Chip tone={tone} truncate title={title}>
        {text}
      </Chip>
    </span>
  );
}

/** Update all's progress (issue #990): one row per member, from the run main keeps. */
function UpdateAllProgress({ run }: { run: FleetUpdateAllRun }) {
  const settled = run.finishedAt !== null;
  return (
    <div data-update-all-run={settled ? "finished" : "running"} className="mb-2 rounded-md border border-line bg-raised px-3 py-2">
      <p className="mb-1 text-xs text-ink-mid">
        {settled ? "Update all finished" : "Update all is running"}
      </p>
      <ul className="divide-y divide-line-soft">
        {run.members.map((member) => {
          const face = UPDATE_ALL_FACE[member.state];
          return (
            <li
              key={member.machineKey}
              data-update-all-member={member.machineKey}
              data-update-all-state={member.state}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs"
            >
              <span className="truncate text-xs text-ink">{member.nickname ?? member.machineKey}</span>
              <Chip tone={face.tone}>
                {member.state === "running" && member.step !== null
                  ? `Updating ${member.step === "omp" ? "omp" : "omp-ui"}…${member.progress === null ? "" : ` ${member.progress}%`}`
                  : face.label}
              </Chip>
              {member.omp !== null && <UpdateAllStepChip product="omp" step={member.omp} />}
              {member.app !== null && <UpdateAllStepChip product="omp-ui" step={member.app} />}
              {member.reason !== null && <span className="min-w-0 flex-1 truncate text-ink-faint">{member.reason}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MachinesSection() {
  const view = useStore((s) => s.fleet);
  const [rollout, setRollout] = useState<FleetMachine | null>(null);
  const [update, setUpdate] = useState<FleetMachine | null>(null);
  const stageLifecycleConfirmation = useStore((s) => s.stageLifecycleConfirmation);
  // ADR-0066: the dialog only asks; the lifecycle confirmation gate owns the
  // run. The version hop and the live-session count the bodies name ride the
  // machine's own report — the same row that opened the dialog.
  const requestUpdateConfirmation = (req: FleetUpdateConfirmRequest): void => {
    const report = view?.machines?.find((m) => m.key === req.machineKey)?.report ?? null;
    if (req.target === "omp") {
      stageLifecycleConfirmation({
        kind: "fleet-update-omp",
        machineKey: req.machineKey,
        machineNickname: req.machineNickname,
        currentVersion: report?.ompVersion ?? null,
        targetVersion: req.version,
      });
    } else if (req.action === "stage") {
      stageLifecycleConfirmation({
        kind: "fleet-stage-app",
        machineKey: req.machineKey,
        machineNickname: req.machineNickname,
        version: req.version,
      });
    } else {
      // Accepting the gate with live sessions running is the "Install when I
      // quit" choice itself; the count comes from the report, not the picker's
      // checkbox, so the body and the eventual request can never disagree.
      stageLifecycleConfirmation({
        kind: "fleet-apply-app",
        machineKey: req.machineKey,
        machineNickname: req.machineNickname,
        liveSessions: report?.liveSessions ?? 0,
      });
    }
  };
  if (view === null) return null;
  const members = (view.machines ?? []).filter((m) => m.key !== LOCAL_MACHINE_KEY);
  // Ready non-container members Update all targets (this computer updates from Settings → Updates).
  const eligible = members.filter((m) => m.status === "ready" && m.report?.packageFormat !== "container").length;
  const runActive = view.updateAll !== null && view.updateAll.finishedAt === null;
  return (
    <Section
      title="Machines"
      action={
        members.length > 0 && (
          // #990: this computer's own update stays on Settings → Updates.
          <Button
            size="xs"
            variant="ghost"
            disabled={eligible === 0 || runActive}
            title={
              runActive
                ? "An Update all run is in progress"
                : eligible === 0
                  ? "No ready non-container member can update"
                  : "Update omp and omp-ui on every ready member; this computer updates from Settings → Updates"
            }
            onClick={() =>
              stageLifecycleConfirmation({ kind: "fleet-update-all", eligible, skipped: members.length - eligible })
            }
          >
            Update all
          </Button>
        )
      }
    >
      {view.updateAll !== null && <UpdateAllProgress run={view.updateAll} />}
      {view.error !== null && (
        <p className="mb-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-mid">{view.error}</p>
      )}
      {view.machines === null ? (
        view.loading && <p className="text-xs text-ink-faint">Reading fleet machines…</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {view.machines.map((machine) => (
            <MachineRow key={machine.key} machine={machine} onRollout={setRollout} onUpdate={setUpdate} />
          ))}
        </ul>
      )}
      {rollout !== null && <ProviderKeyRolloutDialog machine={rollout} onClose={() => setRollout(null)} />}
      {update !== null && (
        <FleetUpdateDialog
          machine={update}
          onClose={() => setUpdate(null)}
          onRequestConfirmation={requestUpdateConfirmation}
        />
      )}
    </Section>
  );
}

/* ----------------------------------------------------------- unresolved */

function PendingRow({ pending }: { pending: FleetPendingDispatch }) {
  const retryable = useStore((s) => pending.dispatchId in s.fleetLastRequests);
  const retryFleetDispatch = useStore((s) => s.retryFleetDispatch);
  const dismissFleetDispatch = useStore((s) => s.dismissFleetDispatch);
  const machine = pending.nickname ?? "This computer";
  return (
    <li className="flex items-center gap-3 py-1.5 text-xs" data-dispatch-id={pending.dispatchId}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs text-ink">{pending.title}</span>
        <span className="block truncate text-ink-faint" title={pending.message}>
          {machine} · {`Outcome unknown — resolves when ${machine} reconnects`}
        </span>
      </span>
      {retryable ? (
        <Button variant="ghost" size="xs" onClick={() => void retryFleetDispatch(pending)}>
          Retry
        </Button>
      ) : (
        <span className="shrink-0 text-ink-faint">Retry unavailable after reload</span>
      )}
      <Button variant="ghost" size="xs" onClick={() => void dismissFleetDispatch(pending.dispatchId)}>
        Dismiss
      </Button>
    </li>
  );
}

function UnresolvedSection() {
  const pending = useStore((s) => s.state?.fleetPending ?? null);
  if (pending === null || pending.length === 0) return null;
  return (
    <Section title="Unresolved">
      <ul className="divide-y divide-line-soft">
        {pending.map((p) => (
          <PendingRow key={p.dispatchId} pending={p} />
        ))}
      </ul>
    </Section>
  );
}

/* ----------------------------------------------------------- dispatches */

function DispatchRow({ row, state }: { row: FleetRow; state: SidebarSessionState }) {
  const openSession = useStore((s) => s.openSession);
  const settleSessions = useStore((s) => s.settleSessions);
  const pullFleetBranch = useStore((s) => s.pullFleetBranch);
  const ew = row.summary.ephemeralWorkspace ?? null;
  const hasMatchingLocalProject = useStore((s) => {
    if (row.nickname === null) return false;
    if (ew !== null) {
      return (
        s.state?.projects.some(
          (p) =>
            p.project.path === ew.originProjectCwd ||
            (ew.originRepositoryKey !== null && p.project.repositoryKey === ew.originRepositoryKey),
        ) ?? false
      );
    }
    return (
      row.repositoryKey !== null &&
      (s.state?.projects.some((p) => p.project.repositoryKey === row.repositoryKey) ?? false)
    );
  });
  const [pulling, setPulling] = useState(false);
  const [pullFeedback, setPullFeedback] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const { summary } = row;
  const canPull =
    hasMatchingLocalProject && row.instanceOnline && (ew !== null || summary.worktree != null || summary.projectCwd !== "");
  const face = SESSION_FACE[state];
  const requestedBy = summary.fleet.requestedBy;
  const handlePull = async (settleAfter: boolean): Promise<void> => {
    if (pulling) return;
    setPulling(true);
    setPullFeedback(null);
    try {
      const result = await pullFleetBranch(summary.tabId);
      if (result === null) {
        setPullFeedback({ tone: "error", text: "Pull failed" });
        return;
      }
      if (!result.ok) {
        setPullFeedback({ tone: "error", text: result.reason });
        return;
      }
      if (result.warning) {
        setPullFeedback({ tone: "warn", text: `Pulled ${result.localBranch} · ${result.warning}` });
      } else {
        setPullFeedback({ tone: "ok", text: `Pulled ${result.localBranch}` });
      }
      if (settleAfter && summary.live === "live") {
        await settleSessions([summary.tabId]);
      }
    } finally {
      setPulling(false);
    }
  };
  return (
    <li className="flex items-center gap-3 py-1 text-xs" data-tab-id={summary.tabId}>
      <Dot tone={face.tone} pulse={face.pulse} title={face.title} />
      <span className="w-28 shrink-0 truncate text-ink-mid">{row.nickname ?? "This computer"}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="truncate text-xs text-ink">{summary.title}</span>
          {ew !== null && (
            <Chip
              tone="copper"
              title={`Disposable workspace for ${ew.projectName} — pull commits back before settling.`}
            >
              Ephemeral
            </Chip>
          )}
        </span>
        <span className="block truncate text-ink-faint">
          {`from ${requestedBy.label}`}
          {requestedBy.kind === "agent" && ` · ${"agent"}`}
          {requestedBy.kind === "webhook" && ` · ${"webhook"}`}
          {requestedBy.kind === "mcp" && ` · ${"MCP client"}`}
          {requestedBy.kind === "routine" && ` · ${"routine"}`}
        </span>
        {pullFeedback !== null && (
          <span
            data-pull-feedback
            className={
              pullFeedback.tone === "error"
                ? "block truncate text-rose"
                : pullFeedback.tone === "warn"
                  ? "block truncate text-copper"
                  : "block truncate text-signal"
            }
            title={pullFeedback.text}
          >
            {pullFeedback.text}
          </span>
        )}
      </span>
      <span className={`shrink-0 ${face.textClass}`}>{face.label}</span>
      {canPull && (
        <Button
          variant="ghost"
          size="xs"
          disabled={pulling}
          title="Pull this remote session's branch into the matching local checkout"
          onClick={() => void handlePull(false)}
        >
          {pulling ? "Pulling…" : "Pull branch"}
        </Button>
      )}
      {canPull && ew !== null && summary.live === "live" && (
        <Button
          variant="ghost"
          size="xs"
          tone="signal"
          disabled={pulling}
          title="Pull commits back into the local checkout, then settle and remove this disposable workspace"
          onClick={() => void handlePull(true)}
        >
          {pulling ? "Pulling…" : "Pull & settle"}
        </Button>
      )}
      <Button variant="ghost" size="xs" onClick={() => void openSession(summary.tabId)}>
        Open
      </Button>
      {summary.live === "live" && (
        <Button
          variant="ghost"
          size="xs"
          title={ew !== null ? "Settle and delete the disposable ephemeral workspace" : undefined}
          onClick={() => void settleSessions([summary.tabId])}
        >
          Settle
        </Button>
      )}
    </li>
  );
}

type BatchDiffMetric =
  | { status: "loading" }
  | { status: "offline" }
  | { status: "clean" }
  | { status: "changes"; files: number; added: number; removed: number }
  | { status: "error" };

type BatchSummaryMetric =
  | { status: "loading" }
  | { status: "offline" }
  | { status: "ready"; text: string }
  | { status: "error" };

interface BatchMemberMetrics {
  diff: BatchDiffMetric;
  summary: BatchSummaryMetric;
}

/** Strips renderSessionSummary's markdown heading prefix to show the latest assistant snippet cleanly. */
function extractSummarySnippet(raw: string): string {
  const marker = "## Where it landed";
  const idx = raw.indexOf(marker);
  const body = idx === -1 ? raw : raw.slice(idx + marker.length);
  return body.trim();
}

/** Elapsed duration from dispatch time to last cached modification (or now while active). */
function formatElapsed(dispatchedAt: string, cachedModified: string | null): string {
  const startMs = Date.parse(dispatchedAt);
  if (Number.isNaN(startMs)) return "—";
  const modifiedMs = cachedModified !== null ? Date.parse(cachedModified) : Number.NaN;
  const endMs = !Number.isNaN(modifiedMs) && modifiedMs >= startMs ? modifiedMs : Date.now();
  const elapsedMs = Math.max(0, endMs - startMs);
  if (elapsedMs < 60_000) return "<1m";
  return formatDuration(elapsedMs);
}

/** Model + thinking level label for a batch comparison chip; null when no model is recorded. */
function modelChipLabel(summary: SessionSummary): string | null {
  if (!summary.model) return null;
  const label = shortModelLabel(summary.model);
  return summary.thinkingLevel ? `${label} · ${summary.thinkingLevel}` : label;
}

/** Spend cost label from SessionSummary.spend; em-dash when unknown. */
function formatSpend(summary: SessionSummary): string {
  const cost = summary.spend?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost)) return "—";
  return formatCost(cost);
}

function BatchCompareCard({
  row,
  state,
  metrics,
  allRows,
  localRepoKeys,
  localProjectPaths,
}: {
  row: FleetRow;
  state: SidebarSessionState;
  metrics: BatchMemberMetrics;
  allRows: readonly FleetRow[];
  localRepoKeys: ReadonlySet<string>;
  localProjectPaths: ReadonlySet<string>;
}) {
  const openSession = useStore((s) => s.openSession);
  const pullFleetBranch = useStore((s) => s.pullFleetBranch);
  const keepBatchWinner = useStore((s) => s.keepBatchWinner);
  const [pulling, setPulling] = useState(false);
  const [settling, setSettling] = useState(false);
  const { summary } = row;
  const ew = summary.ephemeralWorkspace ?? null;
  const face = SESSION_FACE[state];
  const modelLabel = modelChipLabel(summary);
  const hasLocalMatch =
    ew !== null
      ? localProjectPaths.has(ew.originProjectCwd) ||
        (ew.originRepositoryKey !== null && localRepoKeys.has(ew.originRepositoryKey))
      : row.repositoryKey !== null && localRepoKeys.has(row.repositoryKey);
  const canPull =
    row.nickname !== null &&
    row.instanceOnline &&
    hasLocalMatch &&
    (ew !== null || summary.worktree != null || summary.projectCwd !== "");
  const handlePull = async (): Promise<void> => {
    if (pulling) return;
    setPulling(true);
    try {
      await pullFleetBranch(summary.tabId);
    } finally {
      setPulling(false);
    }
  };

  const handleKeepWinner = async (): Promise<void> => {
    if (settling) return;
    setSettling(true);
    try {
      const siblings = allRows
        .filter((other) => other.summary.tabId !== summary.tabId)
        .map((other) => ({
          tabId: other.summary.tabId,
          nickname: other.nickname,
          online: other.instanceOnline,
          live: other.summary.live === "live",
        }));
      await keepBatchWinner(summary.tabId, siblings);
    } finally {
      setSettling(false);
    }
  };

  const diffText =
    metrics.diff.status === "offline"
      ? "offline"
      : metrics.diff.status === "loading"
        ? "Loading…"
        : metrics.diff.status === "error"
          ? "Diff unavailable"
          : metrics.diff.status === "clean"
            ? "No changes"
            : `${metrics.diff.files} ${metrics.diff.files === 1 ? "file" : "files"} · +${metrics.diff.added} / -${metrics.diff.removed}`;

  const summaryText =
    metrics.summary.status === "offline"
      ? "offline"
      : metrics.summary.status === "loading"
        ? "Loading summary…"
        : metrics.summary.status === "error"
          ? "Summary unavailable."
          : metrics.summary.text || "Summary unavailable.";

  return (
    <div
      data-batch-card={summary.tabId}
      className="flex flex-col gap-1.5 rounded border border-line-soft bg-panel/40 p-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Dot tone={face.tone} pulse={face.pulse} title={face.title} />
        <span className="font-medium text-ink">{row.nickname ?? "This computer"}</span>
        <span className={face.textClass}>{face.label}</span>
        {ew !== null && <Chip tone="copper">Ephemeral</Chip>}
        {!row.instanceOnline && <Chip tone="rose">Offline</Chip>}
        {modelLabel !== null && <span data-batch-model><Chip>{modelLabel}</Chip></span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-2xs tabular-nums text-ink-mid">
        <span data-batch-spend title={summary.spend ? `$${summary.spend.cost}` : undefined}>
          {formatSpend(summary)}
        </span>
        <span data-batch-elapsed>{formatElapsed(summary.fleet.dispatchedAt, summary.cachedModified)}</span>
        <span data-batch-diff>{diffText}</span>
      </div>
      <p
        data-batch-summary
        className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-ink-mid"
      >
        {summaryText}
      </p>
      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
        <Button variant="ghost" size="xs" onClick={() => void openSession(summary.tabId)}>
          Open
        </Button>
        {canPull && (
          <Button
            variant="ghost"
            size="xs"
            disabled={pulling}
            title="Pull this remote session's branch into the matching local checkout"
            onClick={() => void handlePull()}
          >
            {pulling ? "Pulling…" : "Pull branch locally"}
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          tone="signal"
          disabled={settling || !row.instanceOnline}
          onClick={() => void handleKeepWinner()}
        >
          Keep winner &amp; settle others
        </Button>
      </div>
    </div>
  );
}

function BatchCompareGrid({
  rows,
  states,
  localRepoKeys,
  localProjectPaths,
}: {
  rows: FleetRow[];
  states: SidebarSessionState[];
  localRepoKeys: ReadonlySet<string>;
  localProjectPaths: ReadonlySet<string>;
}) {
  const [metricsByTab, setMetricsByTab] = useState<Record<string, BatchMemberMetrics>>({});
  const loadKey = rows
    .map((r) => `${r.summary.tabId}:${r.instanceId ?? "local"}:${r.instanceOnline ? "1" : "0"}:${r.summary.ephemeralWorkspace?.workspacePath ?? r.summary.worktree?.path ?? r.summary.projectCwd}:${r.summary.ephemeralWorkspace?.ephemeralBaseSha ?? r.summary.worktree?.base ?? ""}`)
    .join("|");
  useEffect(() => {
    let cancelled = false;
    const initial: Record<string, BatchMemberMetrics> = {};
    for (const row of rows) {
      initial[row.summary.tabId] = row.instanceOnline
        ? { diff: { status: "loading" }, summary: { status: "loading" } }
        : { diff: { status: "offline" }, summary: { status: "offline" } };
    }
    setMetricsByTab(initial);

    for (const row of rows) {
      if (!row.instanceOnline) continue;
      const { tabId } = row.summary;
      const diffCwd = row.summary.ephemeralWorkspace?.workspacePath ?? row.summary.worktree?.path ?? row.summary.projectCwd;
      const diffBase = row.summary.ephemeralWorkspace?.ephemeralBaseSha ?? row.summary.worktree?.base ?? null;
      const targetBackend = backendFor(row.instanceId);

      void targetBackend
        .getBranchDiff(diffCwd, diffBase)
        .then((branch) => {
          if (cancelled) return;
          const files = parseBranchDiff(branch.diff, branch.untracked);
          let added = 0;
          let removed = 0;
          for (const file of files) {
            const counts = diffCounts(file.rows);
            added += counts.added;
            removed += counts.removed;
          }
          const diff: BatchDiffMetric =
            files.length === 0
              ? { status: "clean" }
              : { status: "changes", files: files.length, added, removed };
          setMetricsByTab((prev) => {
            const current = prev[tabId];
            return {
              ...prev,
              [tabId]: { diff, summary: current?.summary ?? { status: "loading" } },
            };
          });
        })
        .catch(() => {
          if (cancelled) return;
          setMetricsByTab((prev) => {
            const current = prev[tabId];
            return {
              ...prev,
              [tabId]: { diff: { status: "error" }, summary: current?.summary ?? { status: "loading" } },
            };
          });
        });

      void targetBackend
        .fleetSessionSummary(tabId)
        .then((raw) => {
          if (cancelled) return;
          const snippet = extractSummarySnippet(raw);
          setMetricsByTab((prev) => {
            const current = prev[tabId];
            return {
              ...prev,
              [tabId]: { diff: current?.diff ?? { status: "loading" }, summary: { status: "ready", text: snippet } },
            };
          });
        })
        .catch(() => {
          if (cancelled) return;
          setMetricsByTab((prev) => {
            const current = prev[tabId];
            return {
              ...prev,
              [tabId]: { diff: current?.diff ?? { status: "loading" }, summary: { status: "error" } },
            };
          });
        });
    }

    return () => {
      cancelled = true;
    };
  }, [loadKey]);

  return (
    <div data-batch-compare-grid className="mt-1.5 grid grid-cols-1 gap-2 md:grid-cols-2">
      {rows.map((row, index) => {
        const fallback: BatchMemberMetrics = row.instanceOnline
          ? { diff: { status: "loading" }, summary: { status: "loading" } }
          : { diff: { status: "offline" }, summary: { status: "offline" } };
        return (
          <BatchCompareCard
            key={row.summary.tabId}
            row={row}
            state={states[index]!}
            metrics={metricsByTab[row.summary.tabId] ?? fallback}
            allRows={rows}
            localRepoKeys={localRepoKeys}
            localProjectPaths={localProjectPaths}
          />
        );
      })}
    </div>
  );
}

/** One dispatch batch (or a lone dispatch): its sessions newest first, with per-state counts. */
function DispatchGroup({
  batchId,
  rows,
  localRepoKeys,
  localProjectPaths,
}: {
  batchId: string | null;
  rows: FleetRow[];
  localRepoKeys: ReadonlySet<string>;
  localProjectPaths: ReadonlySet<string>;
}) {
  const [comparing, setComparing] = useState(false);
  // A joined string, not an array: the selector must compare stably or every
  // rpc frame re-renders the group.
  const statesKey = useStore((s) =>
    rows.map((row) => deriveSidebarSessionState(row.summary, s.rpc[row.summary.tabId], undefined)).join(","),
  );
  const states = statesKey.split(",") as SidebarSessionState[];
  const counts = new Map<SidebarSessionState, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  const canCompare = batchId !== null && rows.length >= 2;
  return (
    <div className="py-1" data-batch-id={batchId ?? undefined}>
      {batchId !== null && (
        <div className="flex items-center gap-2 py-0.5 text-xs">
          <span className="min-w-0 flex-1 truncate font-medium text-ink">{rows[0]!.summary.title}</span>
          {[...counts].map(([state, count]) => (
            <span key={state} className={SESSION_FACE[state].textClass}>
              {/* Mid-phrase after the count: the state word reads lowercase. */}
              {`${count} ${SESSION_FACE[state].label.toLowerCase()}`}
            </span>
          ))}
          {canCompare && (
            <button
              type="button"
              aria-expanded={comparing}
              data-compare-batch={batchId}
              onClick={() => setComparing((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-transparent bg-transparent min-h-6 px-2 py-px text-sm font-medium text-ink-mid transition-[background-color,border-color,color,filter,opacity,transform] duration-150 hover:bg-hover hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
            >
              Compare batch
            </button>
          )}
        </div>
      )}
      <ul className={batchId === null ? undefined : "border-l border-line-soft pl-2"}>
        {rows.map((row, index) => (
          <DispatchRow key={row.summary.tabId} row={row} state={states[index]!} />
        ))}
      </ul>
      {canCompare && comparing && (
        <BatchCompareGrid rows={rows} states={states} localRepoKeys={localRepoKeys} localProjectPaths={localProjectPaths} />
      )}
    </div>
  );
}

function DispatchesSection() {
  const state = useStore((s) => s.state);
  const { localRepoKeys, localProjectPaths } = useMemo(() => {
    const keys = new Set<string>();
    const paths = new Set<string>();
    for (const group of state?.projects ?? []) {
      paths.add(group.project.path);
      if (group.project.repositoryKey !== null) keys.add(group.project.repositoryKey);
    }
    return { localRepoKeys: keys, localProjectPaths: paths };
  }, [state]);
  const groups = useMemo(() => {
    const rows: FleetRow[] = [];
    const collect = (
      sessions: SessionSummary[],
      nickname: string | null,
      instanceId: string | null,
      instanceOnline: boolean,
      repositoryKey: string | null,
    ): void => {
      for (const summary of sessions) {
        if (summary.fleet != null && summary.live === "live") {
          rows.push({
            summary: summary as FleetRow["summary"],
            nickname,
            instanceId,
            instanceOnline,
            repositoryKey: summary.ephemeralWorkspace?.originRepositoryKey ?? repositoryKey,
          });
        }
      }
    };
    for (const group of state?.projects ?? []) {
      collect(group.sessions, null, null, true, group.project.repositoryKey);
    }
    collect(state?.ephemeralSessions ?? [], null, null, true, null);
    for (const instance of state?.remoteInstances ?? []) {
      const online = instance.status === "joined";
      for (const group of instance.projects) {
        collect(group.sessions, instance.nickname, instance.id, online, group.project.repositoryKey);
      }
      collect(instance.ephemeralSessions ?? [], instance.nickname, instance.id, online, null);
    }
    rows.sort((a, b) => b.summary.fleet.dispatchedAt.localeCompare(a.summary.fleet.dispatchedAt));
    // Insertion order follows the newest member, so groups stay newest first.
    const byBatch = new Map<string, { batchId: string | null; rows: FleetRow[] }>();
    for (const row of rows) {
      const { batchId, dispatchId } = row.summary.fleet;
      const key = batchId ?? `dispatch:${dispatchId}`;
      const entry = byBatch.get(key);
      if (entry === undefined) byBatch.set(key, { batchId, rows: [row] });
      else entry.rows.push(row);
    }
    return [...byBatch.entries()];
  }, [state]);
  return (
    <Section title="Dispatches">
      {groups.length === 0 ? (
        <p className="text-xs text-ink-faint">No unsettled dispatches.</p>
      ) : (
        groups.map(([key, group]) => (
          <DispatchGroup
            key={key}
            batchId={group.batchId}
            rows={group.rows}
            localRepoKeys={localRepoKeys}
            localProjectPaths={localProjectPaths}
          />
        ))
      )}
    </Section>
  );
}

/* --------------------------------------------------------------- audit */

/**
 * This machine's own fleet audit ring (#901, ADR-0062): what ran here and
 * who asked, newest first. The node writes the durable lines; this list is
 * the live mirror over `fleet:audit`.
 */
function AuditSection() {
  const audit = useStore((s) => s.fleet?.audit ?? null);
  if (audit === null || audit.length === 0) return null;
  const rows = [...audit].reverse();
  return (
    <Section title="Activity">
      <ul className="divide-y divide-line-soft">
        {rows.map((entry, index) => (
          <li
            key={`${entry.at}-${index}`}
            className="flex flex-wrap items-baseline gap-x-2 py-1 text-xs"
            data-audit-index={index}
          >
            <span className={`shrink-0 font-medium ${entry.accepted ? "text-ink-mid" : "text-rose"}`}>
              {AUDIT_ACTION_LABEL[entry.action]}
            </span>
            <span className="min-w-0 flex-1 truncate text-ink-faint" title={entry.detail}>
              {`${entry.dispatcherLabel} · ${entry.detail}`}
            </span>
            <span className="shrink-0 font-mono tabular-nums text-ink-dim">
              {new Date(entry.at).toLocaleTimeString()}
              {entry.exitCode !== null && ` · exit ${entry.exitCode}`}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* ------------------------------------------------------------ terminals */

/** The fleet terminals this app has open (issue #991): reopen one, or close it to end its shell. */
function TerminalsSection() {
  const terminals = useStore((s) => s.state?.fleetTerminals ?? null);
  const showFleetTerminal = useStore((s) => s.showFleetTerminal);
  const closeFleetTerminal = useStore((s) => s.closeFleetTerminal);
  if (terminals === null || terminals.length === 0) return null;
  return (
    <Section title="Terminals">
      <ul className="divide-y divide-line-soft">
        {terminals.map((ft) => (
          <li key={ft.terminalId} className="flex items-center gap-2 py-1.5 text-xs" data-fleet-terminal-row={ft.terminalId}>
            <Dot tone={ft.exitCode === null ? "signal" : "neutral"} />
            <span className="min-w-0 flex-1 truncate text-xs text-ink">{`Terminal on ${ft.nickname}`}</span>
            <span className="shrink-0 font-mono tabular-nums text-ink-dim">
              {ft.exitCode === null
                ? new Date(ft.openedAt).toLocaleTimeString()
                : ft.exitCode === -1
                  ? "Ended on the member"
                  : `Exited ${ft.exitCode}`}
            </span>
            <Button size="xs" variant="ghost" onClick={() => showFleetTerminal(ft.terminalId)}>
              Show
            </Button>
            <Button size="xs" variant="ghost" tone="rose" onClick={() => void closeFleetTerminal(ft.terminalId)}>
              Close terminal
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* --------------------------------------------------------------- surface */

export function Fleet() {
  const open = useStore((s) => s.fleet !== null);
  const loading = useStore((s) => s.fleet?.loading === true);
  const refreshFleet = useStore((s) => s.refreshFleet);
  const closeFleet = useStore((s) => s.closeFleet);
  const openNewSessionDialog = useStore((s) => s.openNewSessionDialog);
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    return startVisibleInterval(() => void refreshFleet(), FLEET_POLL_MS);
  }, [open, refreshFleet]);

  if (!open) return null;
  return (
    <div className="absolute inset-0 overflow-auto bg-void text-ink">
      <header className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b border-line chrome-void px-3">
        <Label>fleet</Label>
        <span className="flex-1" />
        <IconButton label="Refresh machines" disabled={loading} onClick={() => void refreshFleet()}>
          <IconRefresh />
        </IconButton>
        <Button variant="ghost" size="xs" onClick={() => setAddOpen(true)}>
          Add machine
        </Button>
        <Button tone="signal" variant="solid" size="xs" onClick={() => openNewSessionDialog({ where: "fleet" })}>
          Dispatch
        </Button>
        <IconButton label="Close the Fleet view" onClick={closeFleet}>
          <IconClose />
        </IconButton>
      </header>
      <MachinesSection />
      <TerminalsSection />
      <UnresolvedSection />
      <DispatchesSection />
      <AuditSection />
      {addOpen && <AddMachineDialog onClose={() => setAddOpen(false)} />}
    </div>
  );
}

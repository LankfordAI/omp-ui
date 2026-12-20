import { useEffect, useRef, useState } from "react";
import {
  ROUTINE_CLI_BYPASS_TOOLS,
  ROUTINE_NOTIFY_TOOL_KEY,
  routineFailureStreak,
  routineAllowsAgentNotification,
  type RoutineRecord,
  type RoutineRunRow,
} from "@omp-ui/core/routine";
import { backend } from "../../backend";
import { useDismissal } from "../../lib/use-dismissal";
import { findRecord, useStore } from "../../store";
import { Button, Chip, IconButton, IconClose, Switch } from "../ui";
import { RunHistoryList } from "./RunHistoryList";
import {
  describeSchedule,
  formatRunDuration,
  formatRunSpend,
  formatTimeout,
  formatUsd,
  formatWhen,
  liveRoutineRuns,
  passiveDriftCount,
  resolveRunSpend,
  runsOf,
} from "./routine-format";
/**
 * The routines gallery's slide-over inspector (ports the Artifacts page's
 * detail surface): everything a row can answer without leaving the list —
 * schedule, resolved config, artifact binding, recent runs — plus the enable
 * switch and Run now. It is the quick-glance surface reached from a row's
 * Inspect button, transcript review links, and the waiting-approval attention
 * strip; a direct row/card click lands in the full-pane editor instead.
 * Full editing stays in `RoutineEditor`, reached via "Edit full routine →".
 */
export interface RoutineInspectorProps {
  routine: RoutineRecord;
  /** The host's whole run log; the drawer slices to this routine itself. */
  runs: readonly RoutineRunRow[];
  hostLabel: string;
  /** Host defaults the drawer shows when this routine overrides neither cap. */
  spendDefaults: { warnUsd: number; maxUsd: number };
  readOnly: boolean;
  instanceId: string | null;
  onClose(): void;
  /** Drill into the full-pane editor for this routine. */
  onEdit?(): void;
  /** Create a paused duplicate on the same host and open it. */
  onDuplicate?(): Promise<unknown>;
  /** Open a run's session tab (and let the owner close Routines). */
  onOpenSession(tabId: string): void;
  /** Cancel a live run via the host's routines:stopRun path (#1449). */
  onCancelRun?(run: RoutineRunRow): void;
  /** Live run tabIds currently being stopped (#1449). */
  stoppingTabIds?: ReadonlySet<string>;
}

function ConfigRow({ label, children }: { label: string; children: React.ReactNode }): React.ReactNode {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="shrink-0 text-ink-faint">{label}</dt>
      <dd className="min-w-0 truncate text-right text-ink-mid">{children}</dd>
    </div>
  );
}

export function RoutineInspector({
  routine,
  runs,
  hostLabel,
  spendDefaults,
  readOnly,
  instanceId,
  onClose,
  onEdit,
  onDuplicate,
  onOpenSession,
  onCancelRun,
  stoppingTabIds,
}: RoutineInspectorProps): React.ReactNode {
  const panelRef = useRef<HTMLDivElement>(null);
  const updateRoutine = useStore((s) => s.updateRoutine);
  const runRoutineNow = useStore((s) => s.runRoutineNow);
  const reportError = useStore((s) => s.reportError);
  const backendState = useStore((s) => s.state);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [artifactTitle, setArtifactTitle] = useState<string | null>(null);

  useDismissal({
    open: true,
    refs: panelRef,
    onClose,
    onEscape: onClose,
  });

  useEffect(() => {
    panelRef.current?.focus();
  }, [routine.id]);

  // The artifact library lives on this computer only; remote bindings show the
  // raw id rather than a cross-host describe attempt.
  const artifactId = routine.artifact?.artifactId ?? null;
  useEffect(() => {
    setArtifactTitle(null);
    if (artifactId === null || instanceId !== null || backendState?.artifactLibraryEnabled !== true) return;
    let cancelled = false;
    backend
      .artifactDescribe({ artifactId })
      .then((desc) => {
        if (!cancelled) setArtifactTitle(desc.artifact.title);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [artifactId, instanceId, backendState?.artifactLibraryEnabled]);

  const routineRuns = runsOf(runs, routine.id);
  const recent = routineRuns.slice(0, 5);
  const latest = recent[0];
  const liveRun = liveRoutineRuns(routineRuns)[0] ?? null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (liveRun === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [liveRun !== null]);
  const failureStreak = routineFailureStreak(runs, routine.id);
  const waiting = latest !== undefined && latest.outcome === "waiting-approval";
  const reviewRun = waiting && latest.tabId !== null && !latest.pruned ? latest : null;
  const liveSummary = liveRun?.tabId != null ? findRecord(backendState, liveRun.tabId) : undefined;
  const liveReachable = liveSummary !== undefined;
  const liveDuration = liveRun !== null ? formatRunDuration(liveRun.firedAtMs, undefined, nowMs) : null;
  const liveSpend = liveRun !== null ? formatRunSpend(resolveRunSpend(liveRun, liveSummary)) : null;
  const liveStopping = liveRun?.tabId != null && stoppingTabIds?.has(liveRun.tabId) === true;
  const policyDrift = passiveDriftCount(routine, runs);
  const cliBypassTools = routine.toolPolicy.allow
    .filter((key) => ROUTINE_CLI_BYPASS_TOOLS.has(key))
    .sort();
  const cliBypass = cliBypassTools.length > 0;
  const hasPreHook = routine.scripts.pre.trim() !== "";
  const hasPostHook = routine.scripts.post.trim() !== "";
  const notifications = routine.notifications;
  const hasAnyNotification =
    notifications.onStart ||
    notifications.onApproval ||
    notifications.onComplete ||
    notifications.onFail;
  const agentNotify = routineAllowsAgentNotification(notifications);
  const notifyDenied = routine.toolPolicy.deny.includes(ROUTINE_NOTIFY_TOOL_KEY);

  const toggleEnabled = (): void => {
    updateRoutine(routine.id, { enabled: !routine.enabled }, instanceId).catch((err: unknown) =>
      reportError(err),
    );
  };

  const runNow = (): void => {
    if (readOnly || busy) return;
    setBusy(true);
    setActionError(null);
    runRoutineNow(routine.id, instanceId)
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const duplicate = (): void => {
    if (readOnly || busy || onDuplicate === undefined) return;
    setBusy(true);
    setActionError(null);
    onDuplicate()
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Routine ${routine.name}`}
      data-routine-inspector={routine.id}
      tabIndex={-1}
      className="absolute inset-y-0 right-0 z-20 flex w-full max-w-sm flex-col border-l border-line bg-surface/95 shadow-2xl backdrop-blur-md outline-none"
    >
      <header className="flex shrink-0 items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-ink">
            {routine.name}
            {routine.artifact !== null && (
              <span
                data-routine-artifact-badge
                title="Scheduled artifact refresh"
                className="ml-1.5 align-middle text-[10px] uppercase tracking-wide text-copper"
              >
                refresh
              </span>
            )}
          </h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
            <Chip tone="neutral">{hostLabel}</Chip>
            <span className="truncate" title={routine.destination.projectCwd}>
              {routine.destination.projectCwd.split("/").filter(Boolean).pop() ?? routine.destination.projectCwd}
            </span>
          </p>
        </div>
        <IconButton label="Close inspector" onClick={onClose}>
          <IconClose />
        </IconButton>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-xs">
        {waiting ? (
          <div data-routine-inspector-waiting className="rounded-lg border border-copper/40 bg-copper-wash/30 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <p className="font-medium text-copper">Run waiting on an Approval card.</p>
              {(liveDuration !== null || liveSpend !== null) && (
                <span className="tabular-nums text-ink-mid">
                  {[liveDuration, liveSpend].filter((part): part is string => part !== null).join(" · ")}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {reviewRun !== null && (
                <Button
                  size="xs"
                  variant="solid"
                  tone="copper"
                  onClick={() => onOpenSession(reviewRun.tabId!)}
                >
                  Review approval
                </Button>
              )}
              {!readOnly && onCancelRun !== undefined && latest.tabId !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  tone="rose"
                  disabled={liveStopping}
                  onClick={() => onCancelRun(latest)}
                >
                  {liveStopping ? "Cancelling…" : "Cancel run"}
                </Button>
              )}
            </div>
          </div>
        ) : liveRun !== null ? (
          <div data-routine-inspector-live className="rounded-lg border border-iris/40 bg-iris/10 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <p className="font-medium text-iris">Run in progress.</p>
              {(liveDuration !== null || liveSpend !== null) && (
                <span className="tabular-nums text-ink-mid">
                  {[liveDuration, liveSpend].filter((part): part is string => part !== null).join(" · ")}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {liveReachable && liveRun.tabId !== null && (
                <Button
                  size="xs"
                  variant="solid"
                  tone="iris"
                  onClick={() => onOpenSession(liveRun.tabId!)}
                >
                  Open live run
                </Button>
              )}
              {!readOnly && onCancelRun !== undefined && liveRun.tabId !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  tone="rose"
                  disabled={liveStopping}
                  onClick={() => onCancelRun(liveRun)}
                >
                  {liveStopping ? "Cancelling…" : "Cancel run"}
                </Button>
              )}
            </div>
          </div>
        ) : null}
        <section aria-label="Schedule" className="space-y-1">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Schedule</h3>
          <dl className="divide-y divide-line-soft rounded-lg border border-line-soft bg-raised/60 px-3">
            <ConfigRow label="Repeats">{describeSchedule(routine.schedule) || routine.timeZone}</ConfigRow>
            <ConfigRow label="Time zone">
              <span className="font-mono">{routine.timeZone}</span>
            </ConfigRow>
            <ConfigRow label="Next">
              {routine.enabled && routine.nextRunAtMs !== null ? (
                <span className="font-mono" title={new Date(routine.nextRunAtMs).toLocaleString()}>
                  {formatWhen(routine.nextRunAtMs)}
                </span>
              ) : (
                <span className="text-ink-faint">{routine.enabled ? "Never" : "Paused"}</span>
              )}
            </ConfigRow>
          </dl>
        </section>

        <section aria-label="Configuration" className="space-y-1">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Configuration</h3>
          <dl className="divide-y divide-line-soft rounded-lg border border-line-soft bg-raised/60 px-3">
            <ConfigRow label="Model">{routine.model ?? "Project default"}</ConfigRow>
            {routine.model !== null && <ConfigRow label="Thinking">{routine.thinkingLevel ?? "auto"}</ConfigRow>}
            <ConfigRow label="Spend">
              {`${formatUsd(routine.spend.warnUsd ?? spendDefaults.warnUsd)} warn / ${formatUsd(routine.spend.maxUsd ?? spendDefaults.maxUsd)} max`}
            </ConfigRow>
            <ConfigRow label="Workspace">{routine.destination.workspace}</ConfigRow>
            <ConfigRow label="Mode">{routine.mode}</ConfigRow>
            <ConfigRow label="Timeout">{formatTimeout(routine.timeoutMinutes ?? 30)}</ConfigRow>
            <ConfigRow label="Tool policy">
              {`${routine.toolPolicy.allow.length} allowed · ${routine.toolPolicy.deny.length} denied`}
            </ConfigRow>
            {!hasAnyNotification && <ConfigRow label="Notifications">Off</ConfigRow>}
          </dl>
          {cliBypass && (
            <p
              role="note"
              data-routine-inspector-cli-bypass
              className="rounded-lg border border-copper-dim bg-copper-wash px-3 py-2 text-xs leading-relaxed text-copper"
            >
              Allowing <code className="font-mono">{cliBypassTools.join(", ")}</code> permits external CLIs or scripts
              that bypass Tool policy.
            </p>
          )}
          {policyDrift > 0 && (
            <p
              role="note"
              data-routine-policy-drift
              className="rounded-lg border border-copper-dim bg-copper-wash px-3 py-2 text-xs leading-relaxed text-copper"
            >
              {`${policyDrift} new tool${policyDrift === 1 ? "" : "s"} compiled to Ask as of last fire — open Tool policy to review.`}
            </p>
          )}
        </section>

        {(hasPreHook || hasPostHook) && (
          <section aria-label="Run hooks" data-routine-inspector-hooks className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Run hooks</h3>
            <p
              role="note"
              data-routine-inspector-hooks-warning
              className="rounded-lg border border-copper-dim bg-copper-wash px-3 py-2 text-xs leading-relaxed text-copper"
            >
              {`Runs on ${hostLabel} as the host user, outside Tool policy. Pre hooks run in the registered Project checkout (even for worktree Routines); post hooks run in the run directory, where the finished agent may have modified files.`}
            </p>
            {hasPreHook && (
              <div data-routine-inspector-hook="pre" className="space-y-1">
                <p className="text-ink-faint">Run shell before starting</p>
                <pre
                  data-selectable
                  className="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink"
                >
                  {routine.scripts.pre}
                </pre>
              </div>
            )}
            {hasPostHook && (
              <div data-routine-inspector-hook="post" className="space-y-1">
                <p className="text-ink-faint">Run shell after the run ends</p>
                <pre
                  data-selectable
                  className="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink"
                >
                  {routine.scripts.post}
                </pre>
              </div>
            )}
          </section>
        )}

        {hasAnyNotification && (
          <section aria-label="Notifications" data-routine-inspector-notifications className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Notifications</h3>
            <div className="flex flex-wrap items-center gap-1.5">
              {notifications.onStart && <Chip tone="neutral">On start</Chip>}
              {notifications.onApproval && <Chip tone="neutral">On approval</Chip>}
              {notifications.onComplete && <Chip tone="neutral">On complete</Chip>}
              {notifications.onFail && <Chip tone="neutral">On fail</Chip>}
              {agentNotify && <Chip tone="copper">Agent message</Chip>}
            </div>
            {agentNotify && (
              <p
                role="note"
                data-routine-inspector-agent-notify
                className="rounded-lg border border-copper-dim bg-copper-wash px-3 py-2 text-xs leading-relaxed text-copper"
              >
                {notifyDenied ? (
                  <>
                    Agent completion message is enabled, but{" "}
                    <code className="font-mono">{ROUTINE_NOTIFY_TOOL_KEY}</code> is hard-denied in Tool policy.
                  </>
                ) : (
                  <>
                    Compiles <code className="font-mono">{ROUTINE_NOTIFY_TOOL_KEY}</code> to{" "}
                    <code className="font-mono">allow</code> without prompting. The completion message is untrusted OS
                    display text — clicking only focuses the run tab.
                  </>
                )}
              </p>
            )}
          </section>
        )}

        {routine.artifact !== null && (
          <section aria-label="Artifact refresh" className="space-y-1" data-routine-inspector-artifact>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Artifact refresh</h3>
            <dl className="divide-y divide-line-soft rounded-lg border border-line-soft bg-raised/60 px-3">
              <ConfigRow label="Artifact">
                {artifactTitle ?? (
                  <span className="font-mono text-ink-faint">{routine.artifact.artifactId.slice(0, 8)}</span>
                )}
              </ConfigRow>
              <ConfigRow label="Datasets">{`${routine.artifact.datasetIds.length} selected`}</ConfigRow>
              <ConfigRow label="Auto apply">{routine.artifact.autoApply ? "On" : "Off"}</ConfigRow>
            </dl>
          </section>
        )}

        {actionError !== null && (
          <p role="alert" className="rounded-md border border-rose/30 bg-rose/5 px-2.5 py-1.5 text-rose">
            {actionError}
          </p>
        )}

        <section aria-label="Recent runs" className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Recent runs</h3>
            {failureStreak >= 2 ? (
              <span data-routine-failure-streak={failureStreak} className="inline-flex">
                <Chip tone="rose">{`${failureStreak} failed in a row`}</Chip>
              </span>
            ) : failureStreak === 1 && (latest?.outcome !== "failed" || latest?.reasonCode === "stopped") ? (
              <span data-routine-failure-streak={1} className="inline-flex">
                <Chip tone="rose">Last completed failed</Chip>
              </span>
            ) : null}
          </div>
          <RunHistoryList
            runs={recent}
            onOpen={onOpenSession}
            onCancelRun={onCancelRun}
            stoppingTabIds={stoppingTabIds}
            readOnly={readOnly}
          />
        </section>
      </div>

      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2.5">
        <Switch
          on={routine.enabled}
          disabled={readOnly}
          label={`Enable ${routine.name}`}
          onChange={toggleEnabled}
        />
        <span className="text-xs text-ink-faint">{routine.enabled ? "Enabled" : "Paused"}</span>
        <span className="flex-1" />
        {!readOnly && onDuplicate !== undefined && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={duplicate}>
            Duplicate
          </Button>
        )}
        {!readOnly && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={runNow}>
            ▶ Run now
          </Button>
        )}
        {onEdit !== undefined && (
          <Button size="xs" variant="solid" onClick={onEdit}>
            Edit full routine →
          </Button>
        )}
      </footer>
    </div>
  );
}

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { isUsableShareLink } from "@omp-ui/core/native-share";
import { supportsRpc1992 } from "@omp-ui/core/session-command";
import type { BranchDiffStat, ProjectOpenAvailability, ProjectOpenTarget } from "@omp-ui/core/types";
import { backend } from "../../backend";
import { cn } from "../../lib/cn";
import { copyFallback } from "../../lib/clipboard";
import { contextReadout } from "../../lib/context-readout";
import { formatCompactDuration } from "../../lib/duration";
import { guestHostLabel } from "../../lib/guest-host";
import { visiblePresets } from "../../lib/model-presets";
import type { SessionCardPage } from "../../lib/panel-layout";
import { IS_ELECTRON } from "../../lib/platform";
import { projectKey } from "../../lib/project-key";
import { proposedPlansFor } from "../../lib/proposed-plans";
import { remoteVsCodeRow, useRemoteVsCodeTarget } from "../../lib/remote-vscode";
import { selectSessionCardCounts } from "../../lib/session-card-counts";
import { headlineSpend, spawnedSpendFingerprint, spawnedSpendForTab } from "../../lib/spawned-spend";
import type { RosterAgent } from "../../lib/subagent-roster";
import { useBranchDiffStat } from "../../lib/use-branch-diff-stat";
import { useHostStats } from "../../lib/use-host-stats";
import { useNow } from "../../lib/use-now";
import { findInstance, findOwner, finishWorktreeTabId, sessionCwd, useStore } from "../../store";
import { BranchChip } from "../BranchChip";
import { Dot, MenuItem, MenuSeparator, tipProps } from "../ui";
import { CardMenu, CardRow, CardSection } from "./CardRow";
import { CommitControl } from "./CommitControl";
import { CardIcon } from "./icons";
import { MachineStats } from "./MachineStats";

/** Agent rows on the main card before the rest fold into counts. */
const AGENT_ROWS = 4;

/** The main card: the session's machine, checkout, agents, and a row per page. */
export function CardHome({
  tabId,
  onScreen,
  compact,
  pages,
  roster,
  seenFailures,
  onPage,
  onChanges,
  onHide,
  onJump,
}: {
  tabId: string;
  /** The main card is painting right now; background reads run only then. */
  onScreen: boolean;
  compact: boolean;
  pages: readonly SessionCardPage[];
  roster: readonly RosterAgent[];
  /** Failed agents the user already looked at. */
  seenFailures: ReadonlySet<string>;
  /** Opens a page; `row` names the row to return focus to. */
  onPage: (page: SessionCardPage, row: string) => void;
  onChanges: () => void;
  onHide: () => void;
  /** Uncovers the transcript when the card is over it. */
  onJump?: () => void;
}) {
  const { cwd, projectCwd, chat, worktree, registered, instanceId, finishTabId, planCount } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      const rec = owner?.record;
      return {
        cwd: sessionCwd(rec),
        projectCwd: rec?.projectCwd,
        chat: rec?.chat === true,
        worktree: rec?.worktree != null,
        // A chat or an ephemeral workspace has no registered project behind it.
        registered: rec !== undefined && !rec.chat && rec.ephemeralWorkspace == null,
        instanceId: owner?.instanceId ?? null,
        finishTabId: finishWorktreeTabId(rec, tabId),
        planCount: proposedPlansFor(rec).length,
      };
    }),
  );
  const nickname = useStore((s) => findInstance(s.state, instanceId)?.nickname ?? null);
  const counts = useStore(useShallow((s) => selectSessionCardCounts(s, tabId)));
  const newSession = useStore((s) => s.newSession);
  const openProjectSettings = useStore((s) => s.openProjectSettings);
  const isRepo = useStore(
    (s) => cwd !== undefined && !chat && s.branches[projectKey(instanceId, cwd)]?.repoRoot != null,
  );
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const ompVersion = useStore((s) => s.rpc[tabId]?.capabilities?.ompVersion ?? null);
  const guestHost = useStore((s) => guestHostLabel(s.state, tabId));
  const nativeShareTab = useStore((s) => s.nativeShares.find((row) => row.tabId === tabId) ?? null);
  const nativeShareGuests = useStore((s) => s.nativeSharePresence[tabId]);
  const managedShareStatus = useStore((s) => s.managedShare.status);
  const connectedGuests = nativeShareGuests?.length ?? 0;
  const activeLinkCount = (nativeShareTab?.links ?? []).filter((l) => isUsableShareLink(l, Date.now())).length;
  const multiplayerHint =
    managedShareStatus === "connecting"
      ? "Connecting"
      : connectedGuests > 0
        ? `${connectedGuests} live`
        : managedShareStatus === "interrupted"
          ? "Interrupted"
          : activeLinkCount > 0
            ? `${activeLinkCount} ${activeLinkCount === 1 ? "link" : "links"}`
            : managedShareStatus === "reachable"
              ? "Public"
              : undefined;
  const multiplayerHintTone =
    managedShareStatus === "connecting" || managedShareStatus === "interrupted" ? ("copper" as const) : undefined;
  const stats = useHostStats(instanceId, registered ? (cwd ?? null) : null, onScreen && !isGuest);
  const changes = useBranchDiffStat(tabId, onScreen);
  const machine = guestHost ?? (instanceId === null ? "This computer" : (nickname ?? instanceId));
  // A guest's project path is blank, so the place stands alone there.
  const folder = projectCwd?.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const place = worktree ? "Worktree" : "Checkout";

  const pageRow = (page: SessionCardPage, label: string, hint?: ReactNode, hintTone?: "copper"): ReactNode => (
    <CardRow
      key={page}
      name={page}
      icon={page}
      label={label}
      hint={hint}
      hintTone={hintTone}
      onClick={() => onPage(page, page)}
    />
  );

  return (
    <div className={cn(compact && "[&_button]:min-h-11")}>
      <CardSection>
        <div data-card-row="machine" className="flex items-center gap-2 py-1 pl-2">
          <CardIcon name="machine" className="text-ink-dim" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-ink">{machine}</span>
            <span className="block truncate text-xs text-ink-dim" title={chat ? undefined : cwd}>
              {chat ? "Chat" : folder === "" ? place : `${folder} · ${place.toLowerCase()}`}
            </span>
          </span>
          <CardMenu label="Session card options">
            {(pick) => (
              <>
                {!isGuest && registered && projectCwd !== undefined && (
                  <>
                    <MenuItem
                      onSelect={() =>
                        pick(() => {
                          onJump?.();
                          void newSession(projectCwd, undefined, instanceId);
                        })
                      }
                    >
                      New session here
                    </MenuItem>
                    <MenuItem
                      onSelect={() =>
                        pick(() => {
                          onJump?.();
                          openProjectSettings(projectCwd, instanceId);
                        })
                      }
                    >
                      Project settings…
                    </MenuItem>
                  </>
                )}
                {!isGuest && !chat && cwd !== undefined && cwd !== "" && (
                  <MenuItem
                    onSelect={() =>
                      pick(() => {
                        // Remote web clients on plain http have no async clipboard.
                        if (navigator.clipboard === undefined) copyFallback(cwd);
                        else void navigator.clipboard.writeText(cwd).catch(() => copyFallback(cwd));
                      })
                    }
                  >
                    Copy path
                  </MenuItem>
                )}
                {!chat && !isGuest && <MenuSeparator />}
                <MenuItem onSelect={() => pick(onHide)}>Hide session card</MenuItem>
              </>
            )}
          </CardMenu>
        </div>
        {!isGuest && (
          <MachineStats stats={stats} machine={instanceId === null ? "this computer" : machine} />
        )}
        {isGuest && <GuestModelPresetsRow tabId={tabId} />}
        {!isGuest && registered && IS_ELECTRON && cwd !== undefined && (
          <OpenInRow cwd={cwd} instanceId={instanceId} machine={machine} active={onScreen} />
        )}
      </CardSection>

      {counts.plansPending > 0 && pages.includes("plans") && (
        <CardSection>
          <CardRow
            name="plans"
            icon="plans"
            tone="copper"
            label="Plan waiting for you"
            hint={counts.plansPending > 1 ? counts.plansPending : undefined}
            hintTone="copper"
            onClick={() => onPage("plans", "plans")}
          />
        </CardSection>
      )}

      {!isGuest && !chat && cwd !== undefined && (
        // The branch row asks for the checkout's branch, so it mounts before the answer is known.
        <div className={cn("p-1.5", isRepo ? "border-t border-line-soft" : "hidden")}>
          <div data-card-row="branch">
            <BranchChip
              tabId={tabId}
              projectCwd={cwd}
              instanceId={instanceId}
              finishTabId={finishTabId}
              placement="flow"
              triggerVariant="row"
              density={compact ? "touch" : "desktop"}
            />
          </div>
          {isRepo && (
            <>
              <CommitControl tabId={tabId} uncommittedFiles={changes?.uncommittedFiles ?? null} variant="row" />
              <CardRow
                name="changes"
                icon="changes"
                label="Changes"
                hint={changes === null ? undefined : <ChangesHint stat={changes} />}
                onClick={onChanges}
              />
            </>
          )}
        </div>
      )}

      {isGuest && !chat && changes !== null && changes.repoRoot !== null && (
        <CardSection>
          <CardRow
            name="changes"
            icon="changes"
            label="Changes"
            hint={<ChangesHint stat={changes} />}
            onClick={onChanges}
          />
        </CardSection>
      )}

      {roster.length > 0 && (
        <CardSection>
          <AgentRows
            tabId={tabId}
            roster={roster}
            seenFailures={seenFailures}
            onScreen={onScreen}
            onPage={(row) => onPage("agents", row)}
            onOpened={compact ? onJump : undefined}
          />
        </CardSection>
      )}

      <CardSection>
        {pageRow("todos", "Todos", counts.todosTotal > 0 ? `${counts.todosDone} of ${counts.todosTotal}` : undefined)}
        {roster.length === 0 && pageRow("agents", "Agents")}
        {pages.includes("jobs") &&
          pageRow("jobs", "Jobs", counts.jobsRunning > 0 ? `${counts.jobsRunning} running` : undefined)}
        {pages.includes("plans") &&
          counts.plansPending === 0 &&
          pageRow("plans", "Plans", planCount > 0 ? planCount : undefined)}
        {pages.includes("localFiles") &&
          !isGuest &&
          supportsRpc1992(ompVersion) &&
          pageRow("localFiles", "Local files")}
        {pages.includes("swarm") &&
          pageRow("swarm", "Swarm", counts.swarmWaiting > 0 ? `${counts.swarmWaiting} waiting` : undefined, "copper")}
        {pages.includes("btw") &&
          pageRow("btw", "Side questions", counts.sideQuestions > 0 ? `${counts.sideQuestions} answered` : undefined)}
        {pages.includes("multiplayer") &&
          pageRow("multiplayer", "Multiplayer", multiplayerHint, multiplayerHintTone)}
        {!isGuest && (
          <SessionDetailsRow tabId={tabId} onClick={() => onPage("session", "session")} />
        )}
      </CardSection>
    </div>
  );
}

function ChangesHint({ stat }: { stat: BranchDiffStat }) {
  if (stat.added === 0 && stat.removed === 0) {
    // A binary edit or a bare rename changes files without changing lines.
    return stat.uncommittedFiles === 0
      ? "Clean"
      : `${stat.uncommittedFiles} ${stat.uncommittedFiles === 1 ? "file" : "files"}`;
  }
  return (
    <span className="font-mono">
      <span className="text-signal">+{stat.added}</span> <span className="text-rose">−{stat.removed}</span>
    </span>
  );
}

const OPEN_TARGET: Record<ProjectOpenTarget, string> = {
  vscode: "VS Code",
  files: "Files",
  terminal: "Terminal",
};

/** Opens the session's working tree: host-local targets, or VS Code over Remote-SSH for a member's. */
function OpenInRow({
  cwd,
  instanceId,
  machine,
  active,
}: {
  cwd: string;
  instanceId: string | null;
  machine: string;
  active: boolean;
}) {
  const reportError = useStore((s) => s.reportError);
  const remoteEnabled = useStore((s) => s.state?.remoteVsCodeEnabled === true);
  const remote = useRemoteVsCodeTarget(instanceId, active && remoteEnabled && instanceId !== null);
  const [availability, setAvailability] = useState<ProjectOpenAvailability | null>(null);
  const askLocal = active && instanceId === null && availability === null;
  useEffect(() => {
    if (!askLocal) return;
    let live = true;
    backend.getProjectOpenAvailability().then(
      (answer) => {
        if (live) setAvailability(answer);
      },
      () => {
        // Files needs no discovery, so a failed probe leaves just that.
        if (live) setAvailability({ vsCode: false, terminal: false });
      },
    );
    return () => {
      live = false;
    };
  }, [askLocal]);

  if (instanceId !== null) {
    const row = remoteEnabled ? remoteVsCodeRow(remote, machine) : ({ show: false } as const);
    if (!row.show) return null;
    return (
      <CardRow
        name="open-in"
        icon="open"
        label="Open in VS Code"
        hint={row.reason ?? "Remote-SSH"}
        title={row.reason ?? undefined}
        disabled={row.reason !== null}
        onClick={() => void backend.openRemoteVsCode(instanceId, cwd).catch(reportError)}
      />
    );
  }

  const targets: ProjectOpenTarget[] = [
    ...(availability?.vsCode === true ? (["vscode"] as const) : []),
    "files",
    ...(availability?.terminal === true ? (["terminal"] as const) : []),
  ];
  const open = (target: ProjectOpenTarget): void => void backend.openProject(cwd, target).catch(reportError);
  const [first, ...others] = targets;
  return (
    <CardRow
      name="open-in"
      icon="open"
      label={`Open in ${OPEN_TARGET[first!]}`}
      onClick={() => open(first!)}
      trailing={
        others.length > 0 && (
          <CardMenu label="Open in another app">
            {(pick) =>
              others.map((target) => (
                <MenuItem key={target} onSelect={() => pick(() => open(target))}>
                  {`Open in ${OPEN_TARGET[target]}`}
                </MenuItem>
              ))
            }
          </CardMenu>
        )
      }
    />
  );
}

/** Running agents, then failures nobody looked at, then counts for the rest. */
function AgentRows({
  tabId,
  roster,
  seenFailures,
  onScreen,
  onPage,
  onOpened,
}: {
  tabId: string;
  roster: readonly RosterAgent[];
  seenFailures: ReadonlySet<string>;
  onScreen: boolean;
  onPage: (row: string) => void;
  onOpened?: () => void;
}) {
  const selected = useStore((s) => s.rpc[tabId]?.selectedSubagent ?? null);
  const openSubagent = useStore((s) => s.openSubagent);
  const closeSubagent = useStore((s) => s.closeSubagent);
  const running = roster
    .filter((agent) => agent.phase === "running")
    .sort((a, b) => (a.firstSeenAtMs ?? Number.MAX_SAFE_INTEGER) - (b.firstSeenAtMs ?? Number.MAX_SAFE_INTEGER));
  const failed = roster.filter((agent) => agent.phase === "failed" && !seenFailures.has(agent.id));
  const finished = roster.filter((agent) => agent.phase === "finished").length;
  const rows = [...running, ...failed].slice(0, AGENT_ROWS);
  const moreRunning = Math.max(0, running.length - AGENT_ROWS);
  const moreFailed = running.length + failed.length - rows.length - moreRunning;
  const now = useNow(onScreen && running.length > 0);
  const fold = "rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-hover";
  return (
    <>
      <CardRow
        name="agents"
        icon="agents"
        label={running.length > 0 ? `Agents · ${running.length} running` : "Agents"}
        onClick={() => onPage("agents")}
      />
      <ul>
        {rows.map((agent) => {
          const open = selected === agent.id;
          return (
            <li key={agent.id}>
              <button
                type="button"
                data-card-agent={agent.id}
                aria-pressed={open}
                aria-label={`${open ? "Close" : "Open"} agent ${agent.name}`}
                onClick={() => {
                  if (open) {
                    closeSubagent(tabId);
                    return;
                  }
                  openSubagent(tabId, agent.id);
                  onOpened?.();
                }}
                className={cn(
                  "flex w-full min-w-0 items-center gap-2 rounded-md py-1 pl-3 pr-2 text-left text-xs text-ink-mid transition-colors hover:bg-hover hover:text-ink",
                  open && "bg-hover text-ink",
                )}
              >
                <Dot
                  tone={agent.phase === "failed" ? "rose" : "copper"}
                  pulse={agent.phase === "running"}
                  title={agent.phase === "failed" ? "Failed" : "Running"}
                />
                <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                {agent.phase === "failed" ? (
                  <span className="shrink-0 text-rose">Failed</span>
                ) : (
                  agent.firstSeenAtMs !== null && (
                    <span
                      className="shrink-0 tabular-nums text-ink-dim"
                      {...tipProps("Since omp-ui first saw this agent")}
                    >
                      {formatCompactDuration(Math.max(0, now - agent.firstSeenAtMs))}
                    </span>
                  )
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {(moreRunning > 0 || moreFailed > 0 || finished > 0) && (
        <div className="flex flex-wrap pl-1">
          {moreRunning > 0 && (
            <button type="button" data-card-row="agents-running" onClick={() => onPage("agents-running")} className={cn(fold, "text-ink-dim")}>
              {`${moreRunning} more running`}
            </button>
          )}
          {moreFailed > 0 && (
            <button type="button" data-card-row="agents-failed" onClick={() => onPage("agents-failed")} className={cn(fold, "text-rose")}>
              {`${moreFailed} failed`}
            </button>
          )}
          {finished > 0 && (
            <button type="button" data-card-row="agents-finished" onClick={() => onPage("agents-finished")} className={cn(fold, "text-ink-dim")}>
              {`${finished} finished`}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function SessionDetailsRow({ tabId, onClick }: { tabId: string; onClick: () => void }) {
  const stats = useStore((s) => s.rpc[tabId]?.stats ?? null);
  const usage = useStore((s) => s.rpc[tabId]?.session.contextUsage ?? s.rpc[tabId]?.stats?.contextUsage ?? null);
  const sessionSpend = useStore((s) => s.rpc[tabId]?.sessionSpend ?? null);
  const spawnedKey = useStore((s) => spawnedSpendFingerprint(spawnedSpendForTab(s.state, s.rpc, tabId)));
  const headline = useMemo(() => {
    const { state, rpc } = useStore.getState();
    return headlineSpend(
      stats,
      sessionSpend?.available === true ? sessionSpend.total : null,
      spawnedKey === "" ? null : spawnedSpendForTab(state, rpc, tabId),
    );
  }, [stats, sessionSpend, spawnedKey, tabId]);
  const hint = [
    usage === null ? null : `${Math.round(contextReadout(usage, null).percent)}%`,
    headline === null ? null : `$${headline.cost.toFixed(2)}${headline.partial ? "+" : ""}`,
  ].filter((part) => part !== null);
  return (
    <CardRow
      name="session"
      icon="session"
      label="Session details"
      hint={hint.length > 0 ? hint.join(" · ") : undefined}
      onClick={onClick}
    />
  );
}

function GuestModelPresetsRow({ tabId }: { tabId: string }) {
  const tab = useStore((s) => s.rpc[tabId]);
  const presets = visiblePresets(tab);
  const [expanded, setExpanded] = useState(false);
  if (presets === null) return null;
  const label = presets.active ?? "No active preset";
  return (
    <div data-card-row="model-presets" className="px-2 py-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-xs text-ink-dim hover:text-ink"
      >
        <span className="truncate">Preset: {label}</span>
        <span className="shrink-0 text-[10px]">{expanded ? "Hide" : "Show"}</span>
      </button>
      {expanded && (
        <ul className="mt-1 space-y-0.5 pl-2">
          {presets.names.length === 0 ? (
            <li className="text-xs text-ink-faint">No saved presets</li>
          ) : (
            presets.names.map((name) => (
              <li
                key={name}
                className={cn(
                  "flex items-center justify-between gap-2 truncate text-xs",
                  presets.active === name ? "font-medium text-ink" : "text-ink-dim",
                )}
              >
                <span className="truncate">{name}</span>
                {presets.active === name && <span className="shrink-0 text-[10px]">Active</span>}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

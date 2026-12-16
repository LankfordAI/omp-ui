import { lazy, Suspense, type MouseEvent as ReactMouseEvent } from "react";
import type { AgentAttention } from "./sidebar-agent-attention";
import { ErrorBoundary } from "./ErrorBoundary";
import { relativeTime } from "../lib/format";
import { cn } from "../lib/cn";
import type { AttentionEntry } from "../lib/sidebar-sessions";
import { useStore } from "../store";
import { IconClose, IconButton } from "./ui";
import { TONE_DOT, type Tone } from "./ui/tone";
import { SESSION_FACE } from "./SessionRow";
import { SessionProjectLine } from "./SessionProjectLine";
import { withTitleCard } from "./TitleCardChip";
import { DispatchTether } from "./DispatchTether";
import { SwarmTether } from "./swarm/SwarmTether";
import { PlanReviewTether } from "./PlanReviewTether";
import { countSwarmWorkers, SwarmBeeTrail, SwarmHexCluster, SwarmPill } from "./swarm/SwarmCardAdornments";

const AgentDecision = lazy(() => import("./agents/AgentDecision").then((m) => ({ default: m.AgentDecision })));

const REMINDER_FACE: { tone: Tone; label: string; textClass: string } = {
  tone: "iris",
  label: "Reminder",
  textClass: "text-iris",
};

/**
 * The "Needs attention" stack (issues #1037, #1323): cards for sessions with an
 * unseen reply, a routine Approval card, or an expired timed-snooze reminder,
 * mounted above the session list. The heading is a label, not a toggle: the
 * stack has no collapsed state to remember.
 */
export function AttentionStack({
  entries,
  agents,
  onActivate,
  onReminderContextMenu,
}: {
  entries: AttentionEntry[];
  agents: AgentAttention[];
  onActivate?: () => void;
  onReminderContextMenu?: (entry: AttentionEntry["entry"], event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const openSession = useStore((st) => st.openSession);
  const setSessionSnoozed = useStore((st) => st.setSessionSnoozed);
  const state = useStore((st) => st.state);
  const openAgents = useStore((st) => st.openAgents);
  const count = entries.length + agents.length;
  if (count === 0) return null;
  return (
    // Fenced as its own surface (#1039): the hairline rule alone still read
    // as part of the list. The raised panel + full border separate the digest
    // from the rows it sits above; card hover rides the theme's hover tone so
    // it stays visible on the raised surface.
    <div
      role="group"
      aria-label={`Needs attention (${count})`}
      className="mb-1.5 space-y-0.5 rounded-md border border-line bg-raised/60 p-1"
    >
      <div className="chrome-label px-2 pt-1.5 pb-1 text-ink-dim">
        {`Needs attention (${count})`}
      </div>
      {agents.map((entry) => {
        const { hostId } = entry;
        const review = (itemId: string) => {
          // The queue needs the owning host, not a fetch of the agent's private thread and memory.
          openAgents({ page: "queue", itemId }, hostId);
          onActivate?.();
        };
        if ("decision" in entry) {
          const { decision } = entry;
          return (
            <div key={`decision:${hostId}:${decision.id}`}>
              <ErrorBoundary fallback={() => <p className="px-2 text-sm text-rose">Review this decision in the work queue.</p>}>
                <Suspense fallback={null}>
                  <AgentDecision decision={decision} hostId={hostId} compact />
                </Suspense>
              </ErrorBoundary>
              <button
                type="button"
                className="min-h-11 w-full rounded-md px-2 text-left text-sm text-ink-mid hover:bg-hover hover:text-ink pointer-fine:min-h-7"
                onClick={() => review(decision.itemId)}
              >
                Open in work queue
              </button>
            </div>
          );
        }
        const { failure, owner } = entry;
        const host = state?.remoteInstances.find((r) => r.agentFeatures?.hostId === hostId)?.nickname;
        return (
          <button
            key={`failure:${hostId}:${failure.id}`}
            type="button"
            className="block min-h-11 w-full rounded-md border-l-2 border-rose px-2 py-2 text-left hover:bg-hover"
            onClick={() => review(failure.id)}
          >
            <span className="block truncate text-xs text-ink-mid"><bdi>{owner}</bdi>{host && <> on <bdi>{host}</bdi></>}</span>
            <span className="line-clamp-2 text-sm text-ink [overflow-wrap:anywhere]" dir="auto">{failure.summary}</span>
            <span className="block text-xs text-rose">{failure.state === "blocked" ? "Urgent · Blocked" : "Urgent · Outcome unknown"}</span>
          </button>
        );
      })}
      {entries.map((a) => {
        const face = a.state === "reminder" ? REMINDER_FACE : SESSION_FACE[a.state];
        const { session, dispatch } = a.entry;
        const isReminder = a.state === "reminder";
        const swarm = session.swarm ?? null;
        const rawCount = swarm?.role === "coordinator" ? countSwarmWorkers(state, swarm.swarmId) : 0;
        const memberCount = rawCount > 0 ? rawCount : null;
        return (
          // The dispatch tether (#1226) is the card's sibling, never nested in its button.
          <div
            key={`${a.entry.instanceId ?? "local"}:${session.tabId}`}
            data-sidebar-row-key={`attention:${a.entry.instanceId ?? "local"}:${session.tabId}`}
            className="group/card relative"
            onContextMenu={
              isReminder && onReminderContextMenu !== undefined
                ? (event) => onReminderContextMenu(a.entry, event)
                : undefined
            }
          >
            <button
              type="button"
              onClick={() => {
                void openSession(session.tabId);
                onActivate?.();
              }}
              className={cn(
                "relative block w-full min-w-0 rounded-md px-3 py-2 text-left transition-colors hover:bg-hover/50",
                isReminder && "pr-8",
              )}
            >
              {swarm !== null && <SwarmHexCluster />}
              <span
                aria-hidden
                className={cn("absolute inset-y-1.5 left-0 z-[1] w-0.5 rounded-full", TONE_DOT[face.tone])}
              />
              {/* Round-8 judge, Consistency 1, revised for #1159: the card
                  follows the tile idiom — the project line first (monogram,
                  name, mark age), then the title, then one muted line carrying
                  the state word (coloured like the row's), the label, and the
                  unseen reply. The title rides `withTitleCard` so an omp card
                  title shows its mono chip here exactly as it does in the row,
                  the header, and the palette (issue #838), not raw emoji. */}
              <span className="relative z-[1] flex min-w-0 flex-col gap-0.5">
                <SessionProjectLine
                  project={a.entry.project}
                  badge={swarm !== null ? <SwarmPill membership={swarm} memberCount={memberCount} /> : undefined}
                  nickname={a.entry.nickname}
                  dispatchedBy={
                    dispatch.parent === null
                      ? null
                      : {
                          tabId: dispatch.parent.session.tabId,
                          title: dispatch.parent.session.title,
                          project: dispatch.parent.project,
                        }
                  }
                  trailing={
                    <span className="tabular-nums text-ink-faint">{relativeTime(new Date(a.mark.atMs).toISOString())}</span>
                  }
                />
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 line-clamp-1 break-words text-sm leading-snug text-ink">
                    {withTitleCard(a.entry.session.title)}
                  </span>
                  {swarm !== null && <SwarmBeeTrail hideOnHover={false} />}
                </span>
                <span className="line-clamp-1 break-words text-xs text-ink-dim">
                  <span className={face.textClass}>{face.label}</span>
                  {isReminder ? (
                    <>
                      {" · "}
                      {session.live === "live" ? "Snooze ended" : "Snooze ended — click to resume"}
                    </>
                  ) : a.state === "awaiting-answer" && a.mark.snippet === null ? (
                    <>
                      {" · "}
                      Approval required
                    </>
                  ) : (
                    <>
                      {" · "}
                      <span className="text-ink-faint">Reply</span>
                      {" · "}
                      {a.mark.snippet ?? "The agent posted a new reply."}
                    </>
                  )}
                </span>
              </span>
            </button>
            {isReminder && (
              <IconButton
                label="Dismiss reminder"
                onClick={(event) => {
                  event.stopPropagation();
                  void setSessionSnoozed(session.tabId, false);
                }}
                className="absolute top-1.5 right-1.5 z-10 size-6 opacity-0 transition-opacity group-hover/card:opacity-100 focus-visible:opacity-100"
              >
                <IconClose className="size-3" />
              </IconButton>
            )}
            {dispatch.children.length > 0 && (
              <DispatchTether
                parentTabId={session.tabId}
                parentTitle={session.title}
                children={dispatch.children}
                onActivate={onActivate}
              />
            )}
            {session.swarm?.role === "coordinator" && (
              <SwarmTether
                coordinatorTabId={session.tabId}
                swarmId={session.swarm.swarmId}
                parentTitle={session.title}
                onActivate={onActivate}
              />
            )}
            {session.planReview?.role === "builder" && (
              <PlanReviewTether
                builderTabId={session.tabId}
                parentTitle={session.title}
                onActivate={onActivate}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

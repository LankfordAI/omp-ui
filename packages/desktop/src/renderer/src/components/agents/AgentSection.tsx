import { useEffect, useMemo, useState } from "react";
import type { AgentPage, AgentProfile, AgentSummary, AgentThread } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { agentRoutes } from "../../store/slices/agents";
import { Chevron, IconPlus } from "../ui";
import { refOf } from "./actions";
import { AgentMark } from "./AgentMark";

interface RosterRow {
  agent: AgentSummary;
  profile: AgentProfile;
  page: AgentPage;
  hostLabel: string | null;
  primary: boolean;
  unreadDecisions: number;
  status: "working" | "waiting" | "paused" | "offline" | "idle";
  statusLabel: string;
}

function deriveAgentStatus(
  agent: AgentSummary,
  page: AgentPage,
  online: boolean,
  unreadDecisions: number,
  now: number,
): { status: RosterRow["status"]; label: string } {
  if (!online) return { status: "offline", label: "Offline" };
  if (agent.state === "paused") return { status: "paused", label: "Paused" };
  if (unreadDecisions > 0) {
    return { status: "waiting", label: unreadDecisions === 1 ? "1 decision waiting" : `${unreadDecisions} decisions waiting` };
  }
  const hasModel = agent.modelId !== null && page.models.some((m) => m.id === agent.modelId);
  if (!hasModel) return { status: "waiting", label: "Needs model" };
  const activeItem = page.items.find((i) => i.agentId === agent.agentId && i.state === "active");
  const nextSched = page.schedules.find((s) => s.agentId === agent.agentId && s.enabled && s.nextAt !== null && s.nextAt > now);
  if (activeItem) return { status: "working", label: activeItem.summary };
  if (nextSched?.nextAt) return { status: "idle", label: `Next check ${new Date(nextSched.nextAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` };
  return { status: "idle", label: "Idle" };
}

/**
 * Compact Agents section rendered in Sidebar above session rows and below AttentionStack.
 * Ordering: Primary first, then pinned, then recent by updatedAt with host/agent ID tiebreaker.
 * Shows 3 rows when collapsed; clicking opens Home, expanding reveals topics/jobs/workers.
 */
export function AgentSection({ onActivate }: { onActivate?: () => void }) {
  const state = useStore((s) => s.state);
  const byHost = useStore((s) => s.agentsByHost);
  const agentsView = useStore((s) => s.agentsView);
  const openAgents = useStore((s) => s.openAgents);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const [expandedAll, setExpandedAll] = useState(false);
  const [openAgentId, setOpenAgentId] = useState<string | null>(null);
  const [loadedTopics, setLoadedTopics] = useState<Record<string, AgentThread[]>>({});

  // Fetch operator topics on demand when an agent row is expanded (briefing base does not include topic threads).
  useEffect(() => {
    if (!openAgentId) return;
    const [hostId, agentId] = openAgentId.split(":");
    if (!hostId || !agentId) return;
    let active = true;
    void fetchAgentPage(hostId, { page: "agent", ref: { hostId, agentId }, limit: 30 })
      .then((res) => {
        if (!active) return;
        const topics = res.threads.filter((t) => t.agentId === agentId && t.kind === "topic" && t.audience === "operator");
        setLoadedTopics((prev) => ({ ...prev, [openAgentId]: topics }));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [fetchAgentPage, openAgentId]);

  const localHostId = state?.agentFeatures?.hostId ?? null;
  const routes = useMemo(() => agentRoutes(state), [state]);

  const rows = useMemo<RosterRow[]>(() => {
    if (!state?.persistentAgentsEnabled || !localHostId) return [];
    const now = Date.now();
    const primaryRef = byHost[localHostId]?.primary ?? null;
    const out: RosterRow[] = [];

    for (const [hostId, page] of Object.entries(byHost)) {
      if (!page || page.hostId !== hostId) continue;
      const online = routes.has(hostId);
      const remote = hostId === localHostId
        ? null
        : state.remoteInstances.find((r) => r.agentFeatures?.hostId === hostId) ?? null;
      const hostLabel = remote ? (remote.nickname || hostId.slice(0, 8)) : null;

      for (const agent of page.agents) {
        if (agent.state === "archived") continue;
        const foundProfile = page.profiles?.find((p) => p.agentId === agent.agentId);
        const fallback = defaultMarkForAgent(agent.agentId, agent.name);
        const profile: AgentProfile = foundProfile ?? {
          agentId: agent.agentId,
          mark: fallback.mark,
          accent: fallback.accent,
          imageDigest: null,
          style: "balanced",
          initiative: agent.discovery ? "helpful" : "quiet",
          setupStage: "complete",
          pinned: false,
          quietUntil: null,
          revision: 0,
        };
        const unreadDecisions = page.decisions.filter(
          (d) => d.agentId === agent.agentId && !d.verdict && d.expiresAt > now,
        ).length;
        const isPrimary = primaryRef?.hostId === agent.hostId && primaryRef?.agentId === agent.agentId;
        const derived = deriveAgentStatus(agent, page, online, unreadDecisions, now);
        out.push({
          agent,
          profile,
          page,
          hostLabel,
          primary: isPrimary,
          unreadDecisions,
          status: derived.status,
          statusLabel: derived.label,
        });
      }
    }

    out.sort((a, b) => {
      if (a.primary !== b.primary) return a.primary ? -1 : 1;
      if (a.profile.pinned !== b.profile.pinned) return a.profile.pinned ? -1 : 1;
      if (a.agent.updatedAt !== b.agent.updatedAt) return b.agent.updatedAt - a.agent.updatedAt;
      const hostCmp = a.agent.hostId.localeCompare(b.agent.hostId);
      return hostCmp !== 0 ? hostCmp : a.agent.agentId.localeCompare(b.agent.agentId);
    });
    return out;
  }, [byHost, localHostId, routes, state]);

  if (!state?.persistentAgentsEnabled || !localHostId) return null;

  const visible = expandedAll ? rows : rows.slice(0, 3);
  const hiddenCount = Math.max(0, rows.length - visible.length);

  return (
    <div role="region" aria-label="Agents" className="mb-1.5 border-b border-line-soft pb-1.5">
      <div className="flex items-center justify-between px-1.5 py-1">
        <button
          type="button"
          className="chrome-label text-ink-dim hover:text-ink"
          onClick={() => {
            openAgents({ page: rows.length === 0 ? "team" : "briefing" });
            onActivate?.();
          }}
        >
          Agents{rows.length > 0 ? ` (${rows.length})` : ""}
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="New agent"
            title="New agent"
            onClick={() => {
              openAgents({ page: "create" });
              onActivate?.();
            }}
            className="grid size-6 place-items-center rounded text-ink-dim hover:bg-hover hover:text-ink"
          >
            <IconPlus />
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <button
          type="button"
          onClick={() => {
            openAgents({ page: "team" });
            onActivate?.();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink-mid hover:bg-hover"
        >
          <AgentMark profile={{ mark: "apex", accent: "signal", imageDigest: null }} size={20} busy={false} decorative />
          <span className="truncate">Meet Atlas — set up an assistant</span>
        </button>
      ) : (
        <div className="space-y-0.5">
          {visible.map(({ agent, profile, page, hostLabel, primary, unreadDecisions, status, statusLabel }) => {
            const key = `${agent.hostId}:${agent.agentId}`;
            const active = agentsView?.ref?.hostId === agent.hostId && agentsView?.ref?.agentId === agent.agentId;
            const expanded = openAgentId === key;
            const jobs = page.items.filter((i) => i.agentId === agent.agentId && i.state !== "dismissed").slice(0, 4);
            const topics = (loadedTopics[key] ?? page.threads.filter((t) => t.agentId === agent.agentId && t.kind === "topic")).slice(0, 4);
            const hasChildren = true;
            return (
              <div key={key}>
                <div
                  className={cn(
                    "group flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors",
                    active ? "bg-raised text-ink" : "text-ink-mid hover:bg-hover hover:text-ink",
                  )}
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={expanded ? `Collapse ${agent.name}` : `Expand ${agent.name}`}
                      aria-expanded={expanded}
                      onClick={() => setOpenAgentId(expanded ? null : key)}
                      className="grid size-5 shrink-0 place-items-center rounded text-ink-faint hover:text-ink"
                    >
                      <Chevron open={expanded} />
                    </button>
                  ) : (
                    <span className="w-5 shrink-0" aria-hidden />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      openAgents({ page: "team", ref: refOf(agent) }, agent.hostId);
                      onActivate?.();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <AgentMark
                      profile={profile}
                      size={20}
                      busy={status === "working"}
                      decorative
                      hostId={agent.hostId}
                      status={status}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1">
                        <span className="truncate text-xs font-medium text-ink">{agent.name}</span>
                        {primary && <span className="shrink-0 text-[10px] text-signal">Primary</span>}
                        {hostLabel && <span className="shrink-0 truncate text-[10px] text-ink-faint">· {hostLabel}</span>}
                      </span>
                      <span className="block truncate text-[11px] text-ink-dim">{statusLabel}</span>
                    </span>
                    {unreadDecisions > 0 && (
                      <span
                        aria-label={`${unreadDecisions} unread decisions`}
                        className="shrink-0 rounded-full bg-copper-wash px-1.5 font-mono text-[10px] leading-4 text-copper"
                      >
                        {unreadDecisions}
                      </span>
                    )}
                  </button>
                </div>
                {expanded && hasChildren && (
                  <div className="ml-6 space-y-0.5 border-l border-line-soft pl-2 py-0.5">
                    {topics.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          openAgents({ page: "team", ref: refOf(agent), threadId: t.id }, agent.hostId);
                          onActivate?.();
                        }}
                        className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] text-ink-dim hover:bg-hover hover:text-ink"
                      >
                        # {t.title}
                      </button>
                    ))}
                    {jobs.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          openAgents({ page: "queue", itemId: item.id }, agent.hostId);
                          onActivate?.();
                        }}
                        className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] text-ink-dim hover:bg-hover hover:text-ink"
                      >
                        {item.summary}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {(hiddenCount > 0 || expandedAll) && rows.length > 3 && (
            <button
              type="button"
              onClick={() => setExpandedAll(!expandedAll)}
              className="w-full px-2 py-1 text-left text-[11px] text-ink-dim hover:text-ink"
            >
              {expandedAll ? "Show fewer agents" : `Show ${hiddenCount} more`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

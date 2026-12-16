import { useEffect, useState } from "react";
import type { AgentParticipant, ContextChoice, ContextPreview, Knowledge, Participation } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { useStore } from "../../store";
import { Button, Chip, ConfirmDialog } from "../ui";
import { agentCommand } from "./actions";
import { AgentContextPicker } from "./AgentContextPicker";
import { AgentMark } from "./AgentMark";

/**
 * Geometric participant chips rendered in SessionHud for live invited agents.
 * Manages 20-second authenticated heartbeats while the session is viewed, and
 * exposes Ask, Change scope, Pause, and Remove actions.
 */
export function AgentParticipation({
  tabId,
  sessionId,
  hostId,
  compact,
}: {
  tabId: string;
  sessionId: string;
  hostId: string;
  compact?: boolean;
}) {
  const participation = useStore((s) => s.agentParticipationBySession[`${hostId}:${sessionId}`]);
  const loadParticipation = useStore((s) => s.loadSessionParticipation);
  const sendHeartbeat = useStore((s) => s.sendParticipantHeartbeat);
  const submitAgent = useStore((s) => s.submitAgent);
  const page = useStore((s) => s.agentsByHost[hostId]);
  const hostSeq = page?.seq ?? 0;

  const [activeId, setActiveId] = useState<string | null>(null);
  const [askText, setAskText] = useState("");
  const [revising, setRevising] = useState(false);
  const [reviseMode, setReviseMode] = useState<Participation>("requested");
  const [reviseFollow, setReviseFollow] = useState(false);
  const [reviseAutoShare, setReviseAutoShare] = useState(false);
  const [reviseScope, setReviseScope] = useState<ContextChoice>({ kind: "none" });
  const [reviseKnowledge, setReviseKnowledge] = useState<string[]>([]);
  const [revisePreview, setRevisePreview] = useState<ContextPreview | null>(null);
  const [selectedKnowledge, setSelectedKnowledge] = useState<Knowledge[]>([]);
  const [busy, setBusy] = useState(false);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);

  useEffect(() => {
    if (!revising || !activeId) return;
    const p = (participation?.participants ?? []).find((x) => x.id === activeId);
    if (!p) return;
    let active = true;
    void (async () => {
      const collected: Knowledge[] = [];
      let cursor: number | undefined;
      for (let pageIdx = 0; pageIdx < 5; pageIdx++) {
        const res = await fetchAgentPage(hostId, { page: "memory", ref: { hostId, agentId: p.agentId }, limit: 50, ...(cursor !== undefined ? { cursor } : {}) });
        if (!active) return;
        collected.push(...res.knowledge.filter((k) => k.agentId === p.agentId));
        if (res.next === null) break;
        cursor = res.next;
      }
      if (active) setSelectedKnowledge(collected);
    })().catch(() => {});
    return () => { active = false; };
  }, [activeId, fetchAgentPage, hostId, participation?.participants, revising]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadParticipation(hostId, sessionId);
  }, [hostId, hostSeq, loadParticipation, sessionId]);

  const participants = participation?.participants.filter((p) => p.endedAt === null) ?? [];

  const activeTabId = useStore((s) => s.activeTabId);
  const agentsViewOpen = useStore((s) => s.agentsView !== null);
  const settingsOpen = useStore((s) => s.settingsPage !== null);
  const activeSessionId = useStore((s) => {
    if (!s.activeTabId || !s.state) return null;
    for (const p of s.state.projects) {
      const found = p.sessions.find((x) => x.tabId === s.activeTabId);
      if (found) return found.sessionId;
    }
    const chat = s.state.chats.find((x) => x.tabId === s.activeTabId);
    if (chat) return chat.sessionId;
    for (const r of s.state.remoteInstances) {
      for (const p of r.projects) {
        const rem = p.sessions.find((x) => x.tabId === s.activeTabId);
        if (rem) return rem.sessionId;
      }
    }
    return null;
  });

  // 20-second authenticated heartbeat ONLY while window is visible AND THIS session is the active foreground view
  useEffect(() => {
    const auto = participants.filter((p) => p.mode !== "requested" && p.followNew);
    if (auto.length === 0) return;
    const isActivelyViewed = () =>
      document.visibilityState !== "hidden" &&
      !agentsViewOpen &&
      !settingsOpen &&
      activeSessionId === sessionId;
    const beat = () => {
      if (!isActivelyViewed()) return;
      for (const p of auto) {
        void sendHeartbeat(hostId, { hostId, agentId: p.agentId }, p.id, p.revision);
      }
    };
    const timer = window.setInterval(beat, 20_000);
    return () => window.clearInterval(timer);
  }, [activeSessionId, activeTabId, agentsViewOpen, hostId, participants.map((p) => `${p.id}:${p.revision}:${p.mode}`).join(","), sendHeartbeat, sessionId, settingsOpen]);

  if (participants.length === 0) return null;

  const selected = participants.find((p) => p.id === activeId) ?? null;
  const selectedAgent = selected ? page?.agents.find((a) => a.agentId === selected.agentId) : null;

  function openMenu(p: AgentParticipant) {
    setActiveId(p.id);
    setRevising(false);
    setRevisePreview(null);
    setAskText("");
    setError(null);
    setReviseMode(p.mode);
    setReviseFollow(p.followNew);
    setReviseAutoShare(p.autoShare);
    setReviseScope(p.scope);
    setReviseKnowledge(p.knowledgeIds);
  }

  async function runAction(
    p: AgentParticipant,
    action: "ask" | "pause" | "remove" | "revise",
  ) {
    if (action === "revise" && (!revisePreview || revisePreview.overBudget)) {
      setError("Wait for a valid context preview before confirming scope changes.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ref = { hostId, agentId: p.agentId };
      const intent =
        action === "ask"
          ? { kind: "participant" as const, id: p.id, action: "ask" as const, question: askText.trim() }
          : action === "revise"
            ? {
                kind: "participant" as const,
                id: p.id,
                action: "revise" as const,
                mode: reviseMode,
                followNew: reviseFollow,
                autoShare: reviseMode === "collaborative" ? reviseAutoShare : false,
                context: {
                  sessionId,
                  scope: reviseScope,
                  digest: revisePreview!.digest,
                  knowledgeIds: reviseKnowledge,
                  expiresAt: revisePreview!.expiresAt,
                },
              }
            : { kind: "participant" as const, id: p.id, action };
      const receipt = await submitAgent(agentCommand(ref, intent, p.revision), hostId);
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Action refused.");
        return;
      }
      setActiveId(null);
      setAskText("");
      await loadParticipation(hostId, sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update participant.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={compact ? "flex items-center gap-1" : "flex shrink-0 items-center gap-1 [app-region:no-drag]"}>
        {participants.map((p) => {
          const agent = page?.agents.find((a) => a.agentId === p.agentId);
          const name = agent?.name ?? "Agent";
          const prof = page?.profiles?.find((x) => x.agentId === p.agentId);
          const fallback = defaultMarkForAgent(p.agentId, name);
          const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
          const modeLabel = p.mode === "collaborative" ? "Collaborative" : p.mode === "proactive" ? "Proactive" : "On request";
          return (
            <button
              key={p.id}
              type="button"
              data-tab-id={tabId}
              aria-label={`${name} (${modeLabel}) — manage session participant`}
              onClick={() => openMenu(p)}
              className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-ink hover:bg-hover"
            >
              <AgentMark profile={markProfile} size={16} busy={false} decorative hostId={hostId} />
              <span className="max-w-24 truncate font-medium">{name}</span>
              <span className="text-[10px] text-ink-dim">{modeLabel}</span>
            </button>
          );
        })}
      </div>

      {selected && (
        <ConfirmDialog
          kicker="Session participant"
          title={selectedAgent?.name ?? "Invited agent"}
          tone="iris"
          onClose={() => setActiveId(null)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setActiveId(null)}>Close</Button>
              {selected.mode !== "requested" && (
                <Button variant="ghost" disabled={busy} onClick={() => void runAction(selected, "pause")}>
                  Pause to On request
                </Button>
              )}
              <Button tone="rose" variant="ghost" disabled={busy} onClick={() => void runAction(selected, "remove")}>
                Remove
              </Button>
            </>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap gap-1.5">
              <Chip>{selected.mode}</Chip>
              <Chip>{selected.turnsLeft} turns left</Chip>
              <Chip>Expires {new Date(selected.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Chip>
            </div>

            {!revising ? (
              <div className="space-y-2">
                <label className="grid gap-1 text-ink">
                  Ask {selectedAgent?.name ?? "agent"} (operator-only response, not shared with coding model)
                  <textarea
                    rows={3}
                    value={askText}
                    onChange={(e) => setAskText(e.target.value)}
                    placeholder="Ask a focused question…"
                    className="w-full rounded-md border border-line bg-void p-2 text-sm text-ink"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button size="xs" variant="solid" disabled={busy || !askText.trim()} onClick={() => void runAction(selected, "ask")}>
                    Ask now
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setRevising(true)}>
                    Change scope / renew
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <fieldset className="space-y-1.5">
                  <legend className="font-medium text-ink">Participation mode</legend>
                  <div className="flex flex-wrap gap-2">
                    {(["requested", "proactive", "collaborative"] as const).map((m) => (
                      <label key={m} className="flex cursor-pointer items-center gap-1.5 capitalize">
                        <input
                          type="radio"
                          name="revise-mode"
                          checked={reviseMode === m}
                          onChange={() => {
                            setReviseMode(m);
                            if (m !== "collaborative") setReviseAutoShare(false);
                          }}
                        />
                        {m === "requested" ? "On request" : m}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="flex cursor-pointer items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={reviseFollow}
                    onChange={(e) => setReviseFollow(e.target.checked)}
                  />
                  Share new human/assistant messages while invited{reviseMode !== "requested" ? " (required for automatic review)" : ""}
                </label>
                {reviseMode !== "requested" && !reviseFollow && (
                  <p role="alert" className="text-copper">Explicitly opt in to sharing new messages before saving {reviseMode} mode.</p>
                )}
                {reviseMode === "collaborative" && (
                  <label className="flex cursor-pointer items-center gap-2 text-copper">
                    <input
                      type="checkbox"
                      checked={reviseAutoShare}
                      onChange={(e) => setReviseAutoShare(e.target.checked)}
                    />
                    Allow automatic advisory sharing to the coding model (discloses both agent + coding turn cost; max 3/invite)
                  </label>
                )}
                <AgentContextPicker
                  hostId={hostId}
                  agentRef={{ hostId, agentId: selected.agentId }}
                  sessionId={sessionId}
                  agentKnowledge={selectedKnowledge}
                  scope={reviseScope}
                  knowledgeIds={reviseKnowledge}
                  onScopeChange={setReviseScope}
                  onKnowledgeChange={setReviseKnowledge}
                  onPreviewChange={setRevisePreview}
                />
                <div className="flex gap-2">
                  <Button
                    size="xs"
                    variant="solid"
                    disabled={busy || (reviseMode !== "requested" && !reviseFollow) || revisePreview === null || revisePreview.overBudget}
                    onClick={() => void runAction(selected, "revise")}
                  >
                    Confirm updated scope & renew
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setRevising(false)}>Back</Button>
                </div>
              </div>
            )}
            {error && <p role="alert" className="text-rose">{error}</p>}
          </div>
        </ConfirmDialog>
      )}
    </>
  );
}

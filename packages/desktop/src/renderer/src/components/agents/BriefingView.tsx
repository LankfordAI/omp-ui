import { useEffect, useState, type ReactNode } from "react";
import type { AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { useStore } from "../../store";
import { agentRoutes } from "../../store/slices/agents";
import { Button } from "../ui";
import { agentCommand } from "./actions";
import { AgentMark } from "./AgentMark";
import { byteLength, useHomeAction } from "./HomeControls";
import { AgentDecision } from "./AgentDecision";
import { Freshness, ScrollPane, type Work } from "./WorkQueue";

export function BriefingView({ page, primary, rows, rail, positions, openAgent, openItem }: {
  page: AgentPage;
  primary: AgentSummary;
  rows: Work[];
  rail: ReactNode;
  positions: Map<string, number>;
  openAgent: (agent: AgentSummary) => void;
  openItem: (id: string) => void;
}) {
  const first = rows.find((row) => row.pending);
  const [lastRequest, setLastRequest] = useState(first?.pending?.id);
  // Leave the winning answer visible even if the queue immediately reorders.
  const [lastAnswer, setLastAnswer] = useState<string>();
  const answered = page.decisions.find((d) => d.id === lastRequest && d.verdict);
  const result = answered ?? page.decisions.find((d) => d.id === lastAnswer && d.verdict);
  useEffect(() => {
    if (answered) setLastAnswer(answered.id);
    setLastRequest(first?.pending?.id);
  }, [answered, first?.pending?.id]);
  const open = rows.filter((row) => !row.closed);
  const urgent = open.filter((row) => row.urgent).length;
  const lead = first ?? open[0];
  const decisions = page.decisions.filter((d) => !d.verdict && d.expiresAt > Date.now()).length;
  const state = useStore((s) => s.state);
  const submitAgent = useStore((s) => s.submitAgent);
  const byHost = useStore((s) => s.agentsByHost);
  const localHostId = state?.agentFeatures?.hostId ?? page.hostId;
  const routes = agentRoutes(state);
  const workspaceSettings = byHost[localHostId]?.workspace ?? page.workspace ?? { landing: "resume" as const, revision: 0 };
  const [savingLanding, setSavingLanding] = useState(false);
  const [savingQuiet, setSavingQuiet] = useState(false);

  const upcoming = open.filter((row) => row.next !== null && row.item?.state === "active")
    .sort((a, b) => a.next! - b.next!).slice(0, 4);
  const changes = rows.filter((row) => row.item && row !== first && !upcoming.includes(row))
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.item!.updatedAt - a.item!.updatedAt).slice(0, 5);
  const suggestions = page.items.filter((i) => i.state === "suggested");
  const primaryProf = page.profiles?.find((p) => p.agentId === primary.agentId);
  const primaryFallback = defaultMarkForAgent(primary.agentId, primary.name);
  const primaryMark = primaryProf ?? { mark: primaryFallback.mark, accent: primaryFallback.accent, imageDigest: null };
  const offlineRemotes = (state?.remoteInstances ?? []).filter(
    (r) => r.persistentAgentsEnabled && (!r.agentFeatures?.hostId || !routes.has(r.agentFeatures.hostId)),
  );

  async function toggleLanding(checked: boolean) {
    if (savingLanding) return;
    setSavingLanding(true);
    try {
      await submitAgent(
        agentCommand(null, { kind: "landing", value: checked ? "briefing" : "resume" }, workspaceSettings.revision),
        localHostId,
      );
    } finally {
      setSavingLanding(false);
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <ScrollPane positions={positions} name="briefing" label="Briefing" className="flex-1">
        <div className="mx-auto max-w-2xl space-y-6 px-4 py-5 [overflow-wrap:anywhere] sm:px-7 sm:py-8">
          <header className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <AgentMark profile={primaryMark} size={36} busy={false} decorative hostId={primary.hostId} />
              <button type="button" className="text-left font-medium text-signal hover:underline" onClick={() => openAgent(primary)}>
                Open {primary.name}
              </button>
              <Button
                size="xs"
                variant="ghost"
                disabled={savingQuiet}
                onClick={async () => {
                  setSavingQuiet(true);
                  try {
                    const isQuiet = primaryProf?.quietUntil != null && primaryProf.quietUntil > Date.now();
                    // Quiet until tomorrow 08:00 local time (non-urgent notifications & discovery deferred; decisions/urgent unaffected).
                    const tomorrow8 = new Date();
                    tomorrow8.setDate(tomorrow8.getDate() + 1);
                    tomorrow8.setHours(8, 0, 0, 0);
                    await submitAgent(
                      agentCommand(
                        { hostId: primary.hostId, agentId: primary.agentId },
                        { kind: "profile", patch: { quietUntil: isQuiet ? null : tomorrow8.getTime() } },
                        primaryProf?.revision ?? 0,
                      ),
                      primary.hostId,
                    );
                  } finally {
                    setSavingQuiet(false);
                  }
                }}
              >
                {primaryProf?.quietUntil != null && primaryProf.quietUntil > Date.now() ? "Resume notices" : "Quiet until tomorrow"}
              </Button>
              <label className="ml-auto flex min-h-9 cursor-pointer items-center gap-2 text-xs text-ink-mid">
                <input
                  type="checkbox"
                  disabled={savingLanding}
                  checked={workspaceSettings.landing === "briefing"}
                  onChange={(e) => void toggleLanding(e.target.checked)}
                />
                Open my briefing on launch
              </label>
            </div>
            {offlineRemotes.length > 0 && (
              <p role="status" className="rounded-md border border-copper/40 bg-copper-wash/20 px-3 py-1.5 text-xs text-copper">
                Unavailable hosts (not counted as zero): {offlineRemotes.map((r) => r.nickname || r.id).join(", ")}
              </p>
            )}
            <h2 className="font-display text-2xl leading-tight font-semibold text-ink">
              {decisions ? (decisions === 1 ? "One decision needs you" : `${decisions} decisions need you`)
                : urgent ? "Urgent work needs attention" : "No decisions waiting"}
            </h2>
            <p className="text-base leading-relaxed text-ink-mid">
              {lead?.item && (
                <span className="mb-1 block">
                  <bdi>{lead.owner?.name ?? "An agent"}</bdi>{lead.pending ? " is waiting for your decision on " : lead.item.state === "blocked" ? " is blocked on " : " has an update on "}
                  <button type="button" className="inline text-left text-signal hover:underline" onClick={() => openItem(lead.id)}><bdi>{lead.summary}</bdi></button>.
                </span>
              )}
              {open.length === 0 ? "No open work on this host. Open a conversation to start a task."
                : `${open.length} open ${open.length === 1 ? "item" : "items"} on this host${urgent ? `, ${urgent} urgent` : ""}.`}
              {primary.state === "paused" && " Automatic work is paused. You can still send a message."}
              {primary.vacation && " Vacation defers routine notices, not decisions or urgent work."}
            </p>
          </header>
          {result && (
            <button type="button" className="block w-full text-left text-ink-mid hover:underline" onClick={() => openItem(result.itemId)}>
              <span role="status">{result.verdict === "approve" ? "Approved" : result.verdict === "decline" ? "Declined" : "Expired"}: {result.effect}</span>
            </button>
          )}
          {first?.pending && (
            <div className="space-y-2">
              <AgentDecision decision={first.pending} hostId={page.hostId} />
              <button type="button" className="text-left text-sm text-signal hover:underline" onClick={() => openItem(first.id)}>
                Review source and evidence{first.item && <> · <Freshness at={first.item.updatedAt} /></>}
              </button>
            </div>
          )}
          <PrimaryMessage key={`${primary.agentId}:${primary.epoch}`} primary={primary} page={page} openAgent={openAgent} />
          {changes.length > 0 && (
            <section>
              <h3 className="font-display text-lg font-semibold text-ink">What changed</h3>
              {changes.map(({ id, owner, item, urgent }) => (
                <button type="button" key={id} className="group block w-full space-y-1 border-b border-line py-3 text-left" onClick={() => openItem(id)}>
                  <span className="flex flex-wrap justify-between gap-x-3 text-xs text-ink-dim">
                    <span className={urgent ? "text-rose" : "text-ink-mid"}>{owner?.name ?? "Agent"}: {item!.state}</span>
                    <Freshness at={item!.updatedAt} />
                  </span>
                  <span dir="auto" className="line-clamp-2 font-medium text-ink group-hover:underline">{item!.summary}</span>
                  {item!.result && <span dir="auto" className="line-clamp-3 text-ink-mid">{item!.result}</span>}
                  <span className="block truncate text-xs text-signal">{item!.evidence[0] ?? (item!.quote || "Review item")}</span>
                </button>
              ))}
            </section>
          )}
          <section>
            <h3 className="font-display text-lg font-semibold text-ink">Upcoming work</h3>
            {!upcoming.length && <p className="mt-2 text-ink-dim">No checks scheduled.</p>}
            {upcoming.map((row) => (
              <button key={row.id} type="button" className="block w-full border-b border-line py-3 text-left hover:underline" onClick={() => openItem(row.id)}>
                <span className="block text-xs text-ink-dim">{new Date(row.next!).toLocaleString()} · {row.owner?.name}</span>
                <span className="line-clamp-2 text-ink" dir="auto">{row.summary}</span>
              </button>
            ))}
          </section>
          {suggestions.length > 0 && (
            <section>
              <h3 className="font-display text-lg font-semibold text-ink">Suggestions ({suggestions.length})</h3>
              {suggestions.slice(0, 5).map((item) => (
                <div key={item.id} className="space-y-1.5 border-b border-line py-2.5">
                  <button type="button" className="block w-full text-left hover:underline" onClick={() => openItem(item.id)}>
                    <span className="block text-xs text-ink-dim">{page.agents.find((a) => a.agentId === item.agentId)?.name ?? "Agent"} · Needs your review</span>
                    <span className="line-clamp-2 text-ink" dir="auto">{item.summary}</span>
                  </button>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={async () => {
                        const normalizedSummary = item.summary.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                        const topicHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizedSummary))))
                          .map((b) => b.toString(16).padStart(2, "0")).join("");
                        const evidenceKey = item.evidence[0] ?? item.condition?.grantId ?? item.id;
                        const evidenceDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(item.evidence)))))
                          .map((b) => b.toString(16).padStart(2, "0")).join("");
                        // Snooze ("Not now") suppresses for 7 days and leaves the suggestion resurfaceable (do NOT permanently dismiss).
                        await submitAgent(
                          agentCommand(
                            { hostId: page.hostId, agentId: item.agentId },
                            { kind: "suppressSuggestion", sourceId: evidenceKey, digest: evidenceDigest, topicHash, decision: "snoozed" },
                            item.revision,
                          ),
                          page.hostId,
                        );
                      }}
                    >
                      Not now (7d)
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={async () => {
                        const normalizedSummary = item.summary.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                        const topicHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizedSummary))))
                          .map((b) => b.toString(16).padStart(2, "0")).join("");
                        const evidenceKey = item.evidence[0] ?? item.condition?.grantId ?? item.id;
                        const evidenceDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(item.evidence)))))
                          .map((b) => b.toString(16).padStart(2, "0")).join("");
                        await submitAgent(
                          agentCommand(
                            { hostId: page.hostId, agentId: item.agentId },
                            { kind: "suppressSuggestion", sourceId: evidenceKey, digest: evidenceDigest, topicHash, decision: "not_interested" },
                            item.revision,
                          ),
                          page.hostId,
                        );
                        await submitAgent(
                          agentCommand(
                            { hostId: page.hostId, agentId: item.agentId },
                            { kind: "manageItem", action: "dismiss", itemId: item.id },
                            item.revision,
                          ),
                          page.hostId,
                        );
                      }}
                    >
                      Not interested
                    </Button>
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      </ScrollPane>
      {rail}
    </div>
  );
}

function PrimaryMessage({ primary, page, openAgent }: { primary: AgentSummary; page: AgentPage; openAgent: (agent: AgentSummary) => void }) {
  const features = useStore((s) => s.state?.agentFeatures?.hostId === primary.hostId ? s.state.agentFeatures
    : s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === primary.hostId)?.agentFeatures);
  const blocked = features?.isolation !== "verified" ? features?.reason || "The host hasn’t verified agent isolation."
    : !page.models.some((m) => m.id === primary.modelId) ? "Choose an available model in the agent’s settings to send messages." : null;
  const { run, busy: pending, feedback } = useHomeAction(primary);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const tooLong = byteLength(text) > 64 * 1024;
  async function send() {
    if (!text.trim() || tooLong || pending || blocked) return;
    setSent(false);
    if (await run({ kind: "send", text, threadId: primary.homeId })) {
      setText("");
      setSent(true);
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="space-y-2 rounded-lg border border-line-strong bg-surface p-3">
      {blocked && <p role="status" className="text-copper">{blocked}</p>}
      <textarea rows={2} disabled={!!blocked} readOnly={pending} value={text} placeholder={`Message ${primary.name}`} aria-label={`Message ${primary.name}`}
        className="block max-h-64 w-full resize-y rounded bg-transparent p-1 text-ink placeholder:text-ink-dim"
        onChange={(e) => { setSent(false); setText(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {sent && <span role="status" className="mr-auto text-signal">Message sent</span>}
        <Button variant="ghost" onClick={() => openAgent(primary)}>Open conversation</Button>
        <Button type="submit" variant="solid" disabled={!!blocked || pending || tooLong || !text.trim()}>{pending ? "Sending…" : "Send"}</Button>
      </div>
      {tooLong && <p role="alert" className="text-rose">Shorten your message to 64 KiB or less.</p>}
      {!pending && feedback}
    </form>
  );
}

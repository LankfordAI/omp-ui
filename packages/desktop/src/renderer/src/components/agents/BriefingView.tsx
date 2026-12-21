import { useEffect, useState, type ReactNode } from "react";
import type { AgentItem, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { agentRoutes } from "../../store/slices/agents";
import { Markdown } from "../Markdown";
import { Button, Chip, Kbd, Label, PerimeterSweep } from "../ui";
import { agentCommand } from "./actions";
import { AgentDecision } from "./AgentDecision";
import { AgentMark } from "./AgentMark";
import { useAgentHostCatalog } from "./AgentModelControl";
import { byteLength, formatStatusLabel, sectionCard, useHomeAction } from "./HomeControls";
import { Freshness, ScrollPane, type Work } from "./WorkQueue";

async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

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
  const isQuiet = primaryProf?.quietUntil != null && primaryProf.quietUntil > Date.now();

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

  async function suppressSuggestion(item: AgentItem, decision: "snoozed" | "not_interested") {
    const normalizedSummary = item.summary.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const topicHash = await sha256Hex(normalizedSummary);
    const evidenceKey = item.evidence[0] ?? item.condition?.grantId ?? item.id;
    const evidenceDigest = await sha256Hex(JSON.stringify(item.evidence));
    await submitAgent(
      agentCommand(
        { hostId: page.hostId, agentId: item.agentId },
        { kind: "suppressSuggestion", sourceId: evidenceKey, digest: evidenceDigest, topicHash, decision },
        item.revision,
      ),
      page.hostId,
    );
    if (decision === "not_interested") {
      await submitAgent(
        agentCommand(
          { hostId: page.hostId, agentId: item.agentId },
          { kind: "manageItem", action: "dismiss", itemId: item.id },
          item.revision,
        ),
        page.hostId,
      );
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <ScrollPane positions={positions} name="briefing" label="Briefing" className="stage-surface flex-1">
        <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 [overflow-wrap:anywhere] sm:px-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <AgentMark profile={primaryMark} size={36} busy={false} decorative hostId={primary.hostId} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-display text-base font-semibold text-ink">{primary.name}</span>
                  <Chip tone="signal">Primary</Chip>
                  {primary.state === "paused" && <Chip tone="copper">Paused</Chip>}
                </div>
                <button
                  type="button"
                  className="text-left text-xs text-iris hover:underline"
                  onClick={() => openAgent(primary)}
                >
                  Open {primary.name}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={savingQuiet}
                onClick={async () => {
                  setSavingQuiet(true);
                  try {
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
                {isQuiet ? "Resume notices" : "Quiet until tomorrow"}
              </Button>
              <label className="flex min-h-7 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-xs text-ink-mid hover:border-line-strong">
                <input
                  type="checkbox"
                  disabled={savingLanding}
                  checked={workspaceSettings.landing === "briefing"}
                  onChange={(e) => void toggleLanding(e.target.checked)}
                />
                Open my briefing on launch
              </label>
            </div>
          </div>

          {offlineRemotes.length > 0 && (
            <p role="status" className="rounded-lg border border-copper-dim/50 bg-copper-wash/30 px-3.5 py-2 text-xs text-copper">
              Unavailable hosts (not counted as zero): {offlineRemotes.map((r) => r.nickname || r.id).join(", ")}
            </p>
          )}

          <header className="edge-lit space-y-4 rounded-xl border border-line bg-surface p-5">
            <div className="space-y-1.5">
              <h2 className="font-display text-2xl leading-tight font-semibold text-ink">
                {decisions
                  ? (decisions === 1 ? "One decision needs you" : `${decisions} decisions need you`)
                  : urgent
                    ? "Urgent work needs attention"
                    : "No decisions waiting"}
              </h2>
              <p className="text-sm leading-relaxed text-ink-mid">
                {lead?.item && (
                  <span className="mb-1 block">
                    <bdi className="font-medium text-ink">{lead.owner?.name ?? "An agent"}</bdi>
                    {lead.pending ? " is waiting for your decision on " : lead.item.state === "blocked" ? " is blocked on " : " has an update on "}
                    <button type="button" className="inline text-left font-medium text-iris hover:underline" onClick={() => openItem(lead.id)}>
                      <bdi>{lead.summary}</bdi>
                    </button>.
                  </span>
                )}
                {open.length === 0
                  ? "No open work on this host. Send a message below or open a conversation to start a task."
                  : `${open.length} open ${open.length === 1 ? "item" : "items"} on this host${urgent ? `, ${urgent} urgent` : ""}.`}
                {primary.state === "paused" && " Automatic work is paused. You can still send a message."}
                {primary.vacation && " Vacation defers routine notices, not decisions or urgent work."}
              </p>
            </div>

            <dl className="grid grid-cols-3 gap-2.5 border-t border-line-soft pt-3.5 tabular-nums">
              <div className="rounded-md bg-sunken/70 px-3 py-2">
                <dt className="text-[11px] text-ink-faint">Decisions</dt>
                <dd className={cn("mt-0.5 font-display text-lg font-semibold", decisions > 0 ? "text-copper" : "text-ink")}>
                  {decisions}
                </dd>
              </div>
              <div className="rounded-md bg-sunken/70 px-3 py-2">
                <dt className="text-[11px] text-ink-faint">Open work</dt>
                <dd className="mt-0.5 font-display text-lg font-semibold text-ink">{open.length}</dd>
              </div>
              <div className="rounded-md bg-sunken/70 px-3 py-2">
                <dt className="text-[11px] text-ink-faint">Urgent</dt>
                <dd className={cn("mt-0.5 font-display text-lg font-semibold", urgent > 0 ? "text-rose" : "text-ink")}>
                  {urgent}
                </dd>
              </div>
            </dl>
          </header>

          {result && (
            <button
              type="button"
              className="block w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-left text-xs text-ink-mid hover:border-line-strong hover:text-ink"
              onClick={() => openItem(result.itemId)}
            >
              <span role="status">
                {result.verdict === "approve" ? "Approved" : result.verdict === "decline" ? "Declined" : "Expired"}: {result.effect}
              </span>
            </button>
          )}

          {first?.pending && (
            <div className="space-y-2">
              <AgentDecision decision={first.pending} hostId={page.hostId} />
              <button
                type="button"
                className="text-left text-xs text-iris hover:underline"
                onClick={() => openItem(first.id)}
              >
                Review source and evidence{first.item && <> · <Freshness at={first.item.updatedAt} /></>}
              </button>
            </div>
          )}

          <PrimaryMessage key={`${primary.agentId}:${primary.epoch}`} primary={primary} page={page} openAgent={openAgent} />

          {changes.length > 0 && (
            <section className="space-y-2.5">
              <Label>What changed</Label>
              <div className="space-y-2">
                {changes.map(({ id, owner, item, urgent }) => (
                  <button
                    type="button"
                    key={id}
                    className={`${sectionCard} group block w-full space-y-1.5 text-left transition-colors hover:border-line-strong hover:bg-raised/60`}
                    onClick={() => openItem(id)}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-dim">
                      <span className="flex items-center gap-1.5">
                        <span className="font-medium text-ink-mid">{owner?.name ?? "Agent"}</span>
                        <Chip tone={urgent ? "rose" : item!.state === "active" ? "signal" : "neutral"}>
                          {formatStatusLabel(item!.state)}
                        </Chip>
                      </span>
                      <Freshness at={item!.updatedAt} />
                    </span>
                    <span dir="auto" className="block line-clamp-2 font-medium text-ink group-hover:underline">
                      {item!.summary}
                    </span>
                    {item!.result && (
                      <div dir="auto" className="line-clamp-3 text-xs text-ink-mid">
                        <Markdown text={item!.result} compact allowHtmlPlan={false} />
                      </div>
                    )}
                    <span className="block truncate text-xs text-iris">
                      {item!.evidence[0] ?? (item!.quote || "Review item")}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-2.5">
            <Label>Upcoming work</Label>
            {!upcoming.length ? (
              <div className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-xs text-ink-dim">
                No checks scheduled.
              </div>
            ) : (
              <div className="space-y-1.5">
                {upcoming.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-raised/60"
                    onClick={() => openItem(row.id)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block line-clamp-2 text-sm font-medium text-ink" dir="auto">{row.summary}</span>
                      <span className="mt-0.5 block text-xs text-ink-dim">{row.owner?.name}</span>
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-dim">
                      {new Date(row.next!).toLocaleString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {suggestions.length > 0 && (
            <section className="space-y-2.5">
              <Label>Suggestions ({suggestions.length})</Label>
              <div className="space-y-2">
                {suggestions.slice(0, 5).map((item) => (
                  <div key={item.id} className={`${sectionCard} space-y-2.5`}>
                    <button type="button" className="block w-full text-left hover:underline" onClick={() => openItem(item.id)}>
                      <span className="block text-xs text-ink-dim">
                        {page.agents.find((a) => a.agentId === item.agentId)?.name ?? "Agent"} · Needs your review
                      </span>
                      <span className="mt-0.5 block line-clamp-2 font-medium text-ink" dir="auto">{item.summary}</span>
                    </button>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      <Button size="xs" variant="ghost" onClick={() => void suppressSuggestion(item, "snoozed")}>
                        Not now (7d)
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => void suppressSuggestion(item, "not_interested")}>
                        Not interested
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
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
  const { models: catalogModels } = useAgentHostCatalog(primary.hostId, page.models);
  const hasModel = primary.modelId !== null && (
    page.models.some((m) => m.id === primary.modelId) ||
    catalogModels.some((m) => `${m.provider}/${m.id}` === primary.modelId || m.id === primary.modelId)
  );
  const blocked = features?.isolation !== "verified" ? features?.reason || "The host hasn’t verified agent isolation."
    : !hasModel ? "Choose an available model in the agent’s settings to send messages." : null;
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
    <form
      onSubmit={(e) => { e.preventDefault(); void send(); }}
      className="ambient glass-composer shadow-float relative rounded-lg border border-line transition-colors focus-within:border-ink-mid focus-within:ring-1 focus-within:ring-iris-dim/35"
    >
      {pending && typeof ResizeObserver !== "undefined" && <PerimeterSweep tone="signal" />}
      {blocked && (
        <p role="status" className="border-b border-copper-dim/40 bg-copper-wash/30 px-3.5 py-2 text-xs text-copper">
          {blocked}
        </p>
      )}
      <textarea
        rows={2}
        disabled={!!blocked}
        readOnly={pending}
        value={text}
        placeholder={`Message ${primary.name}…`}
        aria-label={`Message ${primary.name}`}
        className="block max-h-56 w-full resize-none bg-transparent px-3.5 pt-3 pb-2 text-sm leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none disabled:opacity-50"
        onChange={(e) => { setSent(false); setText(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {tooLong && <p role="alert" className="px-3.5 pb-1 text-xs text-rose">Shorten your message to 64 KiB or less.</p>}
      {!pending && feedback && <div className="px-3.5 pb-1 text-xs">{feedback}</div>}
      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft/70 px-2.5 py-1.5 text-xs">
        <Button size="xs" variant="ghost" onClick={() => openAgent(primary)}>Open conversation</Button>
        {sent && <span role="status" className="text-signal">Message sent</span>}
        <span className="ml-auto hidden sm:inline"><Kbd>Ctrl+Enter</Kbd></span>
        <Button size="xs" type="submit" variant="solid" disabled={!!blocked || pending || tooLong || !text.trim()}>
          {pending ? "Sending…" : "Send"}
        </Button>
      </div>
    </form>
  );
}

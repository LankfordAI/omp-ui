import { useEffect, useState } from "react";
import type { AgentPage } from "@omp-ui/core/agents/types";
import { parseLocalChecklist } from "@omp-ui/core/agents/templates";
import { shortModelLabel } from "../../lib/format";
import { thinkingDisplayLabel } from "../../lib/thinking-labels";
import { useStore } from "../../store";
import { Button, Chip, Label } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentMark } from "./AgentMark";
import {
  AgentModelControl,
  pickDefaultAgentModel,
  useAgentHostCatalog,
  useAgentHostFavorites,
} from "./AgentModelControl";
import { field, localZone, sectionCard, subCard } from "./HomeControls";

const STARTER_NOTES = `Send revised timeline to Sam by Friday
Done: book dentist appointment
[x] Pay electricity bill
Share Q3 architecture notes with Priya
Follow up on hosting renewal before Dec 28`;

/**
 * First-visit welcome experience when a loaded owner has zero agents.
 * Native UI copy only — never creates an identity, sets primary, reads work,
 * or bills a model until the operator explicitly confirms.
 */
export function AgentWelcome({
  page,
  onStartScratch,
  onBrowseTemplates,
  onImport,
  onLearnAboutMe,
  onSkip,
}: {
  page: AgentPage;
  onStartScratch: () => void;
  onBrowseTemplates: () => void;
  onImport: () => void;
  onLearnAboutMe: () => void;
  onSkip: () => void;
}) {
  const submitAgent = useStore((s) => s.submitAgent);
  const openAgents = useStore((s) => s.openAgents);
  const [name, setName] = useState("Atlas");
  const [selectedPrompt, setSelectedPrompt] = useState<"promises" | "takeon" | "morning" | "custom">("promises");
  const [notes, setNotes] = useState(STARTER_NOTES);
  const [customText, setCustomText] = useState("");
  const [deselected, setDeselected] = useState<Set<string>>(() => new Set());
  const { models: catalogModels, instanceId } = useAgentHostCatalog(page.hostId, page.models);
  const favorites = useAgentHostFavorites(instanceId);
  const [modelId, setModelId] = useState<string | null>(() => page.models[0]?.id ?? null);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [modelTouched, setModelTouched] = useState(false);
  const [makePrimary, setMakePrimary] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (modelTouched || modelId !== null || catalogModels.length === 0) return;
    const picked = pickDefaultAgentModel(catalogModels, favorites);
    if (picked !== null) setModelId(picked);
  }, [catalogModels, favorites, modelId, modelTouched]);

  const checklist = parseLocalChecklist(notes);
  const keptChecklist = checklist.filter((item) => !deselected.has(item.id));
  const selectedPageModel = modelId ? page.models.find((m) => m.id === modelId) ?? null : null;
  const selectedCatalogModel = modelId
    ? catalogModels.find((m) => `${m.provider}/${m.id}` === modelId || (m.provider === "isolated" && m.id === modelId)) ?? null
    : null;
  const selectedModelLabel = modelId
    ? selectedCatalogModel
      ? selectedCatalogModel.name || selectedCatalogModel.id
      : selectedPageModel
        ? `${selectedPageModel.account} / ${selectedPageModel.name ?? selectedPageModel.model}`
        : shortModelLabel(modelId)
    : null;

  function toggleItem(id: string) {
    setDeselected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function createAndTry() {
    if (!name.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const purpose = selectedPrompt === "promises"
        ? "Track commitments and follow-ups from my notes."
        : selectedPrompt === "morning"
          ? "Prepare a calm morning briefing with priorities and deadlines."
          : "Help with personal admin, research, and project follow-ups.";
      const receipt = await submitAgent(
        agentCommand(
          null,
          {
            kind: "create",
            name: name.trim(),
            avatar: "",
            purpose,
            modelId,
            thinkingLevel,
            timeZone: localZone,
          },
          0,
        ),
        page.hostId,
      );
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Could not create agent.");
        return;
      }
      const ref = { hostId: page.hostId, agentId: receipt.id };
      // Persist geometric apex mark + profile stage
      await submitAgent(
        agentCommand(ref, { kind: "profile", patch: { mark: "apex", accent: "signal", setupStage: "complete" } }, 0),
        page.hostId,
      );
      // Optional separate explicit primary choice using the controller's own local primaryRevision
      if (makePrimary) {
        const st = useStore.getState();
        const localId = st.state?.agentFeatures?.hostId ?? page.hostId;
        const controllerRev = st.agentsByHost[localId]?.primaryRevision ?? page.primaryRevision;
        const primaryRes = await submitAgent(
          agentCommand(null, { kind: "setPrimary", ref }, controllerRev),
          localId,
        );
        if (primaryRes.status === "blocked" || primaryRes.status === "conflict") {
          setError(primaryRes.reason ?? "Agent created, but could not set as primary.");
        }
      }
      // Save ALL chosen checklist follow-ups as suggestions (no silent dropping); check every receipt
      if (selectedPrompt === "promises" && keptChecklist.length > 0) {
        const failures: string[] = [];
        for (const item of keptChecklist) {
          const res = await submitAgent(
            agentCommand(
              ref,
              {
                kind: "manageItem",
                action: "suggest",
                value: { summary: item.text, quote: item.text, dueAt: null, condition: null, urgent: false },
              },
              0,
            ),
            page.hostId,
          );
          if (res.status === "blocked" || res.status === "conflict") {
            failures.push(res.reason ?? item.text);
          }
        }
        if (failures.length > 0) {
          setError(`Created agent, but ${failures.length} suggestion(s) could not be saved: ${failures[0]}`);
        }
      } else if (selectedPrompt === "custom" && customText.trim() && modelId) {
        const sent = await submitAgent(
          agentCommand(ref, { kind: "send", text: customText.trim() }, receipt.revision),
          page.hostId,
        );
        if (sent.status === "blocked" || sent.status === "conflict") {
          setError(sent.reason ?? "Created agent, but first message was refused.");
        }
      }
      openAgents({ page: "team", ref }, page.hostId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Creation failed.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="stage-surface min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className={`${sectionCard} edge-lit flex flex-wrap items-center gap-4`}>
          <AgentMark profile={{ mark: "apex", accent: "signal", imageDigest: null }} size={64} busy={false} decorative />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="font-display text-2xl font-semibold text-ink">Meet {name.trim() || "Atlas"}</h2>
            <p className="text-sm leading-relaxed text-ink-mid">
              Start with a useful result without a project, schedule, or connected account. Nothing is saved or sent until you confirm below.
            </p>
          </div>
        </header>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick starting points">
          <Button
            size="xs"
            selected={selectedPrompt === "promises"}
            onClick={() => setSelectedPrompt("promises")}
          >
            Find things I promised to do
          </Button>
          <Button
            size="xs"
            selected={selectedPrompt === "takeon"}
            onClick={() => { setSelectedPrompt("takeon"); onBrowseTemplates(); }}
          >
            Show me what you can take on
          </Button>
          <Button
            size="xs"
            selected={selectedPrompt === "morning"}
            onClick={() => setSelectedPrompt("morning")}
          >
            Show me a morning with you
          </Button>
          <Button
            size="xs"
            selected={selectedPrompt === "custom"}
            onClick={() => setSelectedPrompt("custom")}
          >
            Ask in your own words
          </Button>
        </div>

        {selectedPrompt === "promises" && (
          <section className={`${sectionCard} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">Local checklist preview (free, no model call)</h3>
              <span className="text-xs text-ink-dim">One item per line · Done: and [x] ignored</span>
            </div>
            <textarea
              aria-label="Editable notes checklist"
              rows={5}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={`${field} mt-0 font-mono text-xs`}
            />
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-mid">
                Extracted follow-ups ({keptChecklist.length} selected to save as suggestions after creation):
              </p>
              {checklist.length === 0 ? (
                <p className="text-xs text-ink-dim">No open items found. Add a line without Done: or [x].</p>
              ) : (
                <ul className="space-y-1">
                  {checklist.map((item) => {
                    const checked = !deselected.has(item.id);
                    return (
                      <li key={item.id}>
                        <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-hover">
                          <input type="checkbox" checked={checked} onChange={() => toggleItem(item.id)} />
                          <span className={checked ? "text-ink" : "text-ink-dim line-through"}>{item.text}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}

        {selectedPrompt === "morning" && (
          <section className={`${sectionCard} space-y-3 text-sm text-ink-mid`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-ink">Example morning briefing</h3>
              <Chip>Static preview</Chip>
            </div>
            <p className="text-xs leading-relaxed">
              Once created, a morning briefing aggregates waiting decisions, deadlines, and any sources you explicitly attach — never private sessions.
            </p>
            <div className="grid gap-2 sm:grid-cols-3 text-xs">
              <div className={subCard}>
                <Label>Needs you</Label>
                <p className="mt-1 text-ink">1 pending approval before a scheduled check runs</p>
              </div>
              <div className={subCard}>
                <Label>Today’s focus</Label>
                <p className="mt-1 text-ink">2 follow-ups due before 16:00</p>
              </div>
              <div className={subCard}>
                <Label>Quiet watches</Label>
                <p className="mt-1 text-ink">All checked sources unchanged</p>
              </div>
            </div>
          </section>
        )}

        {selectedPrompt === "custom" && (
          <section className={`${sectionCard} space-y-2`}>
            <label className="grid gap-1 text-xs font-medium text-ink-mid">
              First message (runs one paid model turn after creation if a model is selected)
              <textarea
                rows={3}
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                placeholder="Help me organize my week around three priorities…"
                className={field}
              />
            </label>
          </section>
        )}

        <section className="edge-lit space-y-3 rounded-xl border border-line-strong bg-raised p-4 text-sm">
          <h3 className="font-semibold text-ink">Review before creating</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium text-ink-mid">
              Assistant name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                className={field}
              />
            </label>
            <div className="grid gap-1 text-xs text-ink-mid">
              <span>Model &amp; thinking</span>
              <AgentModelControl
                hostId={page.hostId}
                pageModels={page.models}
                modelId={modelId}
                thinkingLevel={thinkingLevel}
                disabled={creating}
                label="Model"
                onChange={(next) => {
                  setModelTouched(true);
                  setModelId(next.modelId);
                  setThinkingLevel(next.thinkingLevel);
                }}
              />
            </div>
          </div>
          <p className="text-xs text-ink-dim">
            Host: <code className="font-mono">{page.hostId.slice(0, 8)}</code> · Model:{" "}
            {selectedModelLabel
              ? `${selectedModelLabel}${thinkingLevel ? ` (${thinkingDisplayLabel(thinkingLevel)} thinking)` : ""}`
              : "None (inactive draft)"}
            {" · No schedules or external access enabled."}
          </p>
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-ink">
            <input type="checkbox" checked={makePrimary} onChange={(e) => setMakePrimary(e.target.checked)} />
            Make {name.trim() || "Atlas"} my primary assistant (optional)
          </label>
          {error && <p role="alert" className="text-xs text-rose">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="solid" disabled={creating || !name.trim()} onClick={() => void createAndTry()}>
              {creating ? "Creating…" : modelId ? "Create and try once" : "Create inactive draft"}
            </Button>
            <Button variant="ghost" onClick={onLearnAboutMe}>Get to know me</Button>
            <Button variant="ghost" onClick={onStartScratch}>Start from scratch</Button>
            <Button variant="ghost" onClick={onBrowseTemplates}>Browse templates</Button>
            <Button variant="ghost" onClick={onImport}>Import</Button>
            <Button variant="ghost" className="ml-auto" onClick={onSkip}>Skip</Button>
          </div>
        </section>
      </div>
    </div>
  );
}

export { refOf };

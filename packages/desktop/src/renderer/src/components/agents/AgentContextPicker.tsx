import { useEffect, useState } from "react";
import type {
  AgentRef,
  ContextChoice,
  ContextPreview,
  Knowledge,
} from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { Button } from "../ui";

/**
 * Shared explicit context & knowledge chooser for Consult once, Invite to session,
 * and Revise scope. Defaults to None; shows exact preview bytes, exclusions,
 * and selected knowledge content before confirmation.
 */
export function AgentContextPicker({
  hostId,
  agentRef,
  sessionId,
  agentKnowledge,
  scope,
  knowledgeIds,
  onScopeChange,
  onKnowledgeChange,
  onPreviewChange,
  compact,
}: {
  hostId: string;
  agentRef: AgentRef;
  sessionId: string;
  agentKnowledge: readonly Knowledge[];
  scope: ContextChoice;
  knowledgeIds: string[];
  onScopeChange: (next: ContextChoice) => void;
  onKnowledgeChange: (next: string[]) => void;
  onPreviewChange: (preview: ContextPreview | null) => void;
  compact?: boolean;
}) {
  const previewFn = useStore((s) => s.previewAgentSessionContext);
  const [preview, setPreview] = useState<ContextPreview | null>(null);
  const [availableEntries, setAvailableEntries] = useState<ContextPreview["entries"]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleKnowledge = agentKnowledge.filter((k) => k.enabled && k.kind !== "draft");

  // Load selectable entries when switching to "selected" mode
  useEffect(() => {
    if (scope.kind !== "selected" || availableEntries.length > 0) return;
    let active = true;
    void previewFn(hostId, agentRef, sessionId, { kind: "visible" }, [])
      .then((res) => { if (active && res) setAvailableEntries(res.entries.slice(-24)); })
      .catch(() => {});
    return () => { active = false; };
  }, [agentRef.agentId, availableEntries.length, hostId, previewFn, scope.kind, sessionId]);

  useEffect(() => {
    let active = true;
    if (scope.kind === "selected" && (!scope.ids || scope.ids.length === 0)) {
      setPreview(null);
      onPreviewChange(null);
      return;
    }
    // Immediately invalidate prior preview on any scope/selection/knowledge change so stale digests can never be submitted.
    setPreview(null);
    onPreviewChange(null);
    setLoading(true);
    setError(null);
    void previewFn(hostId, agentRef, sessionId, scope, knowledgeIds)
      .then((res) => {
        if (!active) return;
        setPreview(res);
        onPreviewChange(res);
      })
      .catch((err) => {
        if (!active) return;
        setPreview(null);
        onPreviewChange(null);
        setError(err instanceof Error ? err.message : "Could not preview session context.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [agentRef.agentId, agentRef.hostId, hostId, knowledgeIds.join(","), previewFn, scope.kind, scope.ids?.join(","), sessionId]);

  function toggleEntry(id: string) {
    const current = scope.ids ?? [];
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : current.length < 12 ? [...current, id] : current;
    onScopeChange({ kind: "selected", ids: next });
  }

  return (
    <div className="space-y-3 text-xs">
      <fieldset className="space-y-1.5">
        <legend className="font-medium text-ink">Visible session context to share</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Session context scope">
          {([
            ["none", "None (question only)"],
            ["summary", "Summary extract"],
            ["selected", "Selected messages (max 12)"],
            ["visible", "Full visible transcript"],
          ] as Array<[ContextChoice["kind"], string]>).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={scope.kind === kind}
              onClick={() => onScopeChange(kind === "selected" ? { kind: "selected", ids: scope.ids ?? [] } : { kind })}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs",
                compact && "min-h-11",
                scope.kind === kind ? "border-signal bg-signal-wash text-ink font-medium" : "border-line bg-void text-ink-mid hover:bg-hover",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      {scope.kind === "selected" && (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-line bg-sunken p-2">
          {availableEntries.length === 0 ? (
            <p className="text-ink-dim">No visible human/assistant messages available on this branch yet.</p>
          ) : (
            availableEntries.map((entry) => {
              const checked = (scope.ids ?? []).includes(entry.id);
              return (
                <label key={entry.id} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 hover:bg-hover">
                  <input type="checkbox" checked={checked} onChange={() => toggleEntry(entry.id)} />
                  <span className="shrink-0 font-medium text-ink-dim">{entry.role === "user" ? "You" : "Assistant"}:</span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-ink">{entry.text}</span>
                </label>
              );
            })
          )}
        </div>
      )}

      {eligibleKnowledge.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="font-medium text-ink">Agent knowledge to include (optional, max 4 KiB)</legend>
          <div className="max-h-28 space-y-1 overflow-y-auto rounded-md border border-line bg-sunken p-2">
            {eligibleKnowledge.map((k) => {
              const checked = knowledgeIds.includes(k.id);
              return (
                <label key={k.id} className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      onKnowledgeChange(e.target.checked ? [...knowledgeIds, k.id] : knowledgeIds.filter((id) => id !== k.id))
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <strong className="text-ink">{k.title}</strong>
                    <span className="block truncate text-ink-dim">{k.text}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {loading && <p className="text-ink-dim" role="status">Building verified context preview…</p>}
      {error && <p className="text-rose" role="alert">{error}</p>}
      {preview && (
        <div className="space-y-1.5 rounded-md border border-line bg-sunken p-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-dim">
            <span>
              {preview.entries.length} {preview.entries.length === 1 ? "message" : "messages"} · {preview.totalBytes.toLocaleString()} / {preview.budgetBytes.toLocaleString()} B
            </span>
            <span>Visible prose only</span>
          </div>
          {preview.exclusions.length > 0 && (
            <p className="text-[11px] text-ink-dim">Excluded: {preview.exclusions.join(", ")}.</p>
          )}
          {preview.overBudget && (
            <p role="alert" className="text-rose">{preview.error ?? "Context exceeds safety budget. Pick a narrower scope."}</p>
          )}
          {preview.entries.length > 0 && (
            <details>
              <summary className="cursor-pointer text-signal">Inspect exact text to share</summary>
              <div className="mt-1.5 max-h-36 space-y-1 overflow-y-auto rounded bg-void p-2 text-[11px]">
                {preview.entries.map((e) => (
                  <p key={e.id} className="whitespace-pre-wrap break-words">
                    <strong className="text-ink-dim">{e.role === "user" ? "You" : "Assistant"}:</strong> {e.text}
                  </p>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export { Button };

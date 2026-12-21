import { useLayoutEffect, useRef, useState } from "react";
import type { AgentIntent, AgentModel, AgentPage, AgentSettings, AgentSummary, Receipt } from "@omp-ui/core/agents/types";
import { thinkingDisplayLabel } from "../../lib/thinking-labels";
import { useStore } from "../../store";
import { Button, Chip } from "../ui";
import { agentCommand, refOf } from "./actions";

export type HomeProps = { agent: AgentSummary; page: AgentPage };
export const field =
  "mt-1 block w-full min-w-0 rounded-md border border-line bg-raised px-2.5 py-1.5 text-sm text-ink transition-colors duration-150 placeholder:text-ink-faint focus:border-ink-mid focus:outline-none disabled:pointer-events-none disabled:opacity-40";
export const compactField =
  "h-7 min-w-0 rounded-md border border-line bg-raised px-2 text-xs text-ink transition-colors duration-150 placeholder:text-ink-faint focus:border-ink-mid focus:outline-none disabled:pointer-events-none disabled:opacity-40";
export const sectionCard = "rounded-lg border border-line bg-surface p-4";
export const subCard = "rounded-md border border-line-soft bg-sunken/70 p-3";
export const heading = "text-sm font-semibold text-ink";
export const hint = "text-xs leading-relaxed text-ink-dim";
export const link = "tap-target text-left text-iris hover:underline";
export const row = "flex flex-wrap items-center gap-2";
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).byteLength;
export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const STATUS_LABELS: Record<string, string> = {
  "needs-setup": "Needs setup",
  connected: "Connected",
  available: "Available",
  expired: "Expired",
  unavailable: "Unavailable",
  active: "Active",
  paused: "Paused",
  archived: "Archived",
  waiting: "Waiting",
  blocked: "Blocked",
  unknown: "Needs review",
  suggested: "Suggested",
  resolved: "Resolved",
  dismissed: "Dismissed",
  draft: "Draft",
  tried: "Tried",
  assignment: "Assignment",
  suggestion: "Suggestion",
  condition: "Condition",
  scheduled: "Scheduled",
};

export function formatStatusLabel(status: string): string {
  const known = STATUS_LABELS[status];
  if (known) return known;
  const cleaned = status.replace(/[-_]+/g, " ").trim();
  return cleaned ? cleaned[0]!.toUpperCase() + cleaned.slice(1) : status;
}

/** Keep feedback next to its form. In particular, a late startTopic receipt must
 * not navigate back after the operator switches agents or closes the view. */
export function useHomeAction(agent: AgentSummary) {
  const submit = useStore(s => s.submitAgent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  useLayoutEffect(() => () => { pending.current = null; }, []);

  async function run(intent: AgentIntent, revision = agent.revision): Promise<Receipt | null> {
    if (pending.current !== null) return null;
    const primary = intent.kind === "setPrimary";
    const command = agentCommand(primary ? null : refOf(agent), intent, revision);
    pending.current = command.requestId;
    setBusy(true);
    setError(null);
    try {
      const receipt = await submit(command, primary ? undefined : agent.hostId);
      if (pending.current !== command.requestId) return null;
      if (receipt.status === "accepted" || receipt.status === "duplicate") return receipt;
      setError(receipt.status === "conflict" ? "This changed elsewhere. Review the latest version before trying again."
        : receipt.reason || "The host blocked this request. Review the agent’s access and settings.");
    } catch (cause) {
      if (pending.current === command.requestId) setError(cause instanceof Error ? cause.message : "Couldn’t reach the host. Check Activity before trying again.");
    } finally {
      if (pending.current === command.requestId) {
        pending.current = null;
        setBusy(false);
      }
    }
    return null;
  }
  return {
    run, busy, disabled: busy || agent.state === "archived",
    feedback: error ? <p role="alert" className="text-rose">{error}</p> : busy ? <span role="status" className="text-ink-dim">Saving…</span> : null,
  };
}

export function ConfirmAction({ label, message, disabled, onConfirm }: {
  label: string; message: string; disabled: boolean; onConfirm: () => Promise<Receipt | null>;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="xs" variant="ghost" tone="rose" disabled={disabled} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-rose-dim/60 bg-rose-wash/40 p-2.5 text-xs"
      onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
      }}
    >
      <p className="basis-full leading-relaxed text-ink-mid">{message}</p>
      <Button size="xs" variant="solid" tone="rose" disabled={disabled} onClick={async () => { if (await onConfirm()) setOpen(false); }}>
        Confirm {label.toLowerCase()}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  );
}

export function priced(model: AgentModel) {
  return model.inputMicroUsdPerMillion !== null && model.outputMicroUsdPerMillion !== null;
}

export function dollars(micro: number) {
  return (micro / 1_000_000).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 6 });
}

export function BudgetSummary({ settings, model }: { settings: AgentSettings; model?: AgentModel }) {
  const { dailyMicroUsd, dailyCalls, dailyTokens, thinkingLevel } = settings;
  const known = model && priced(model);
  const blocked = !model || (known ? !dailyMicroUsd : dailyMicroUsd > 0 || !dailyCalls || !dailyTokens);
  const thinkingText = thinkingLevel ? ` · ${thinkingDisplayLabel(thinkingLevel)} thinking` : "";
  return (
    <div className="space-y-2 rounded-md border border-line-soft bg-sunken/70 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink">
          {model ? `${model.name ?? model.model} (${model.account})${thinkingText}` : "No model selected"}
        </span>
        <Chip tone={blocked ? "copper" : "signal"}>
          {blocked ? "Automatic model calls blocked" : "Daily limits active"}
        </Chip>
      </div>
      <p className="leading-relaxed text-ink-dim">
        {model
          ? known
            ? `${dollars(model.inputMicroUsdPerMillion!)} input and ${dollars(model.outputMicroUsdPerMillion!)} output per million tokens.`
            : "Cost unknown. Dollar limits can’t be enforced. Set a call limit and a token limit, and leave the dollar limit at zero."
          : "Select an available model in Settings to get replies."}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-line-soft pt-2 tabular-nums sm:grid-cols-3">
        {known && (
          <div>
            <dt className="text-[11px] text-ink-faint">Daily limit</dt>
            <dd className={dailyMicroUsd ? "font-medium text-ink-mid" : "font-medium text-copper"}>
              {dollars(dailyMicroUsd)}{!dailyMicroUsd && " (blocks auto)"}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[11px] text-ink-faint">Calls</dt>
          <dd className="font-medium text-ink-mid">{dailyCalls > 0 ? dailyCalls.toLocaleString() : "No cap"}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-faint">Tokens</dt>
          <dd className="font-medium text-ink-mid">{dailyTokens > 0 ? dailyTokens.toLocaleString() : "No cap"}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-faint">Hours</dt>
          <dd className="font-medium text-ink-mid">
            {String(settings.startHour).padStart(2, "0")}:00–{String(settings.endHour).padStart(2, "0")}:00 {settings.timeZone}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-faint">Discovery</dt>
          <dd className="font-medium text-ink-mid">
            {settings.discovery ? `Every ${settings.frequencyMinutes}m` : "Off"}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-faint">Timeout</dt>
          <dd className="font-medium text-ink-mid">{settings.timeoutSeconds}s</dd>
        </div>
      </dl>
    </div>
  );
}

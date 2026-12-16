import { useLayoutEffect, useRef, useState } from "react";
import type { AgentIntent, AgentModel, AgentPage, AgentSettings, AgentSummary, Receipt } from "@omp-ui/core/agents/types";
import { thinkingDisplayLabel } from "../../lib/thinking-labels";
import { useStore } from "../../store";
import { Button } from "../ui";
import { agentCommand, refOf } from "./actions";

export type HomeProps = { agent: AgentSummary; page: AgentPage };
export const field = "mt-1 block w-full min-w-0 rounded-md border border-line-strong bg-sunken px-2 py-1.5 text-sm text-ink focus:border-signal-dim disabled:text-ink-faint";
export const heading = "font-semibold text-base text-ink";
export const hint = "text-sm leading-relaxed text-ink-dim";
export const link = "tap-target text-left text-iris hover:underline";
export const row = "flex flex-wrap items-center gap-2";
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).byteLength;
export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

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
  if (!open) return <Button tone="rose" disabled={disabled} onClick={() => setOpen(true)}>{label}</Button>;
  return <div className={row} onKeyDown={e => {
    if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
  }}>
    <p className="basis-full text-ink-mid">{message}</p>
    <Button tone="rose" disabled={disabled} onClick={async () => { if (await onConfirm()) setOpen(false); }}>Confirm {label.toLowerCase()}</Button>
    <Button onClick={() => setOpen(false)}>Cancel</Button>
  </div>;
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
  return <div className={hint}>
    {model ? <p>{model.name ?? model.model} ({model.account}){thinkingText}. {known
      ? `${dollars(model.inputMicroUsdPerMillion!)} input and ${dollars(model.outputMicroUsdPerMillion!)} output per million tokens.`
      : "Cost unknown. Dollar limits can’t be enforced. Set a call limit and a token limit, and leave the dollar limit at zero."}</p>
      : <p>Select an available model in Settings to get replies.</p>}
    <p className={blocked ? "text-copper" : "text-ink-mid"}>
      {blocked ? "Automatic model calls blocked." : "Daily limits:"}
      {known && ` ${dollars(dailyMicroUsd)}${!dailyMicroUsd ? " blocks automatic work" : ""}.`}
      {dailyCalls > 0 && ` Calls: ${dailyCalls.toLocaleString()}.`}
      {dailyTokens > 0 && ` Tokens: ${dailyTokens.toLocaleString()}.`}
    </p>
    <p>Weekdays {String(settings.startHour).padStart(2, "0")}:00–{String(settings.endHour).padStart(2, "0")}:00 in {settings.timeZone}.
      {settings.discovery ? ` Discovery every ${settings.frequencyMinutes} minutes.` : " Discovery off."} Timeout: {settings.timeoutSeconds} seconds.</p>
  </div>;
}

import { useState } from "react";
import type { AgentBinding, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { displayMessage } from "../../backend";
import { randomUuid } from "../../lib/random-id";
import { useStore } from "../../store";
import { Button, Chip, Disclosure } from "../ui";
import { agentCommand } from "./actions";
import { field, heading, hint, row, sectionCard, subCard } from "./HomeControls";

const KIND_LABELS: Record<AgentBinding["kind"], string> = {
  alerts: "Android alerts",
  event: "Signed event",
  mcp: "MCP client",
  telegram: "Telegram",
  peer: "Peer",
};

export function AgentBindings({ agent, page }: { agent: AgentSummary; page: AgentPage }) {
  const [kind, setKind] = useState<AgentBinding["kind"]>("alerts");
  const [accountId, setAccount] = useState("");
  const [recipientId, setRecipient] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = useStore((s) => s.submitAgent);

  async function bind(action: "connect" | "rotate" | "revoke" | "disconnect" | "reconnect", binding: AgentBinding) {
    setError(""); setBusy(true); setCode("");
    try {
      const receipt = await submit(agentCommand(agent, action === "reconnect"
        ? { kind: "reconnectTelegram", bindingId: binding.id }
        : { kind: "manageBinding", action, binding }, binding.revision));
      if (receipt.status !== "accepted") throw new Error(receipt.reason ?? "Refresh and try again");
      if (binding.kind === "alerts" && receipt.reason) setCode(receipt.reason);
      setAccount(""); setRecipient("");
    } catch (err) { setError(displayMessage(err)); }
    finally { setBusy(false); }
  }

  return (
    <section className={`${sectionCard} space-y-3`}>
      <div className={row}>
        <h3 className={`${heading} mr-auto`}>Channels &amp; alerts</h3>
        {page.bindings.length > 0 && <Chip>{page.bindings.length}</Chip>}
      </div>
      <p className={hint}>Optional, scoped to this agent. External messages cannot approve work. Set credentials on the home host, never here.</p>

      {page.bindings.length > 0 && (
        <ul className="space-y-2">
          {page.bindings.map((binding) => (
            <li key={binding.id} className={`${subCard} space-y-2 text-xs`}>
              <div className={row}>
                <span className="mr-auto min-w-0 truncate font-medium text-ink">
                  {KIND_LABELS[binding.kind]} · {binding.accountId} / {binding.recipientId}
                </span>
                <Chip tone={binding.enabled ? "signal" : "neutral"}>
                  {binding.enabled ? "Enabled" : "Disconnected"}
                </Chip>
              </div>
              <details className="select-text text-[11px] text-ink-faint">
                <summary className="cursor-pointer py-0.5 hover:text-ink-dim">Technical details</summary>
                <code className="mt-1 block break-all font-mono">{binding.id} · revision {binding.revision}</code>
              </details>
              {binding.enabled && (
                <div className="space-y-2">
                  {page.failedBindings?.includes(binding.id) && (
                    <p role="status" className="text-copper">
                      Polling stopped. Check the bot credential and remove any competing webhook or poller before reconnecting.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {page.failedBindings?.includes(binding.id) && (
                      <Button size="xs" variant="outline" disabled={busy} onClick={() => void bind("reconnect", binding)}>
                        Reconnect Telegram
                      </Button>
                    )}
                    <Button size="xs" variant="ghost" disabled={busy} onClick={() => void bind("rotate", binding)}>
                      {binding.kind === "alerts" ? "New pairing code" : "Rotate credential"}
                    </Button>
                    <Button size="xs" variant="ghost" tone="rose" disabled={busy} onClick={() => void bind("revoke", binding)}>
                      Revoke
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {code && (
        <div role="status" className="space-y-1.5 rounded-md border border-signal-dim/60 bg-signal-wash/25 p-2.5 text-xs">
          <div className="font-medium text-ink">One-time pairing code · expires in five minutes</div>
          <code className="block select-text break-all font-mono text-ink">{code}</code>
          <Button size="xs" variant="ghost" onClick={() => setCode("")}>Hide</Button>
        </div>
      )}

      <Disclosure
        className="rounded-md border border-line-soft bg-sunken/60 px-2.5 py-2"
        summary={<span className="text-xs font-medium text-ink-mid">Add channel or alert</span>}
      >
        <form
          className="mt-2.5 grid gap-2.5 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            void bind("connect", { id: randomUuid(), agentId: agent.agentId, kind, accountId, recipientId, revision: 0, enabled: true });
          }}
        >
          <label className="grid gap-1 font-medium text-ink-mid">
            Channel type
            <select
              className={field}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as AgentBinding["kind"]); setAccount(""); setRecipient(""); setCode("");
              }}
            >
              <option value="alerts">Android alerts</option>
              <option value="event">Signed event</option>
              <option value="mcp">MCP client</option>
              <option value="telegram">Telegram</option>
            </select>
          </label>
          <p className={hint}>
            {kind === "alerts"
              ? "Pair a saved host from the Android app. Background checks are best effort, about every 15 minutes. Alerts never contain messages."
              : "After connecting, configure this binding ID and revision on the host. The channel cannot receive messages until a matching credential is available."}
          </p>
          <label className="grid gap-1 font-medium text-ink-mid">
            {kind === "telegram" ? "Bot ID" : "Account label"}
            <input className={field} required pattern="[a-zA-Z0-9_.@-]+" maxLength={80} value={accountId} onChange={(e) => setAccount(e.target.value)} />
          </label>
          <label className="grid gap-1 font-medium text-ink-mid">
            {kind === "telegram" ? "Chat ID.sender ID.topic ID (0 for no topic)" : kind === "alerts" ? "Device label" : "Recipient label"}
            <input className={field} required pattern="[a-zA-Z0-9_.@-]+" maxLength={80} value={recipientId} onChange={(e) => setRecipient(e.target.value)} />
          </label>
          <div>
            <Button type="submit" size="xs" variant="solid" disabled={busy || agent.state === "archived"}>Connect</Button>
          </div>
        </form>
      </Disclosure>

      {error && <p role="alert" className="text-xs text-rose">{error}</p>}
    </section>
  );
}

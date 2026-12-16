import { useState } from "react";
import type { AgentBinding, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { displayMessage } from "../../backend";
import { randomUuid } from "../../lib/random-id";
import { useStore } from "../../store";
import { agentCommand } from "./actions";

const field = "block min-h-10 w-full rounded-md border border-line bg-sunken px-2 py-1 text-ink";
const button = "min-h-10 rounded-md border border-line px-3 hover:bg-raised disabled:opacity-50";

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
  return <section className="grid gap-3 border-t border-line pt-4 text-sm text-ink-dim">
    <h3 className="font-semibold text-ink">Channels and alerts</h3>
    <p>Optional, scoped to this agent. External messages cannot approve work. Set credentials on the home host, never here.</p>
    {page.bindings.map((binding) => <div key={binding.id} className="grid min-w-0 gap-2">
      <div className="break-all">{binding.kind} · {binding.accountId} / {binding.recipientId} · {binding.enabled ? "Enabled" : "Disconnected"}</div>
      <code className="select-text break-all text-xs">{binding.id} · revision {binding.revision}</code>
      {binding.enabled && <div className="flex flex-wrap gap-2">
        {page.failedBindings?.includes(binding.id) && <>
          <p role="status" className="w-full text-copper">Polling stopped. Check the bot credential and remove any competing webhook or poller before reconnecting.</p>
          <button className={button} disabled={busy} onClick={() => void bind("reconnect", binding)}>Reconnect Telegram</button>
        </>}
        <button className={button} disabled={busy} onClick={() => void bind("rotate", binding)}>{binding.kind === "alerts" ? "New pairing code" : "Rotate credential"}</button>
        <button className={button} disabled={busy} onClick={() => void bind("revoke", binding)}>Revoke</button>
      </div>}
    </div>)}
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      void bind("connect", { id: randomUuid(), agentId: agent.agentId, kind, accountId, recipientId, revision: 0, enabled: true });
    }}>
      <label>Connection<select className={field} value={kind} onChange={(e) => {
        setKind(e.target.value as AgentBinding["kind"]); setAccount(""); setRecipient(""); setCode("");
      }}>
        <option value="alerts">Android alerts</option><option value="event">Signed event</option>
        <option value="mcp">MCP client</option><option value="telegram">Telegram</option>
      </select></label>
      {kind === "alerts" ? <p>Pair a saved host from the Android app. Background checks are best effort, about every 15 minutes. Alerts never contain messages.</p> :
        <p>After connecting, configure this binding ID and revision on the host. The channel cannot receive messages until a matching credential is available.</p>}
      <label>{kind === "telegram" ? "Bot ID" : "Account label"}<input className={field} required pattern="[a-zA-Z0-9_.@-]+" maxLength={80} value={accountId} onChange={(e) => setAccount(e.target.value)} /></label>
      <label>{kind === "telegram" ? "Chat ID.sender ID.topic ID (0 for no topic)" : kind === "alerts" ? "Device label" : "Recipient label"}
        <input className={field} required pattern="[a-zA-Z0-9_.@-]+" maxLength={80} value={recipientId} onChange={(e) => setRecipient(e.target.value)} /></label>
      <button className={`${button} justify-self-start`} disabled={busy || agent.state === "archived"}>Connect</button>
    </form>
    {code && <div role="status" className="grid gap-1">One-time pairing code · expires in five minutes
      <code className="select-text break-all text-ink">{code}</code><button className={button} onClick={() => setCode("")}>Hide</button></div>}
    {error && <p role="alert" className="text-copper">{error}</p>}
  </section>;
}

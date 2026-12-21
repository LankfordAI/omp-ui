import { useEffect, useMemo, useState } from "react";
import type { AgentConnection } from "@omp-ui/core/agents/types";
import { useStore } from "../../store";
import { Button, Chip, Disclosure } from "../ui";
import { agentCommand } from "./actions";
import { field, formatStatusLabel, heading, hint, row, sectionCard, subCard, type HomeProps } from "./HomeControls";

const STATUS_TONE: Record<NonNullable<AgentConnection["status"]>, "signal" | "copper" | "neutral" | "rose"> = {
  connected: "signal",
  available: "signal",
  "needs-setup": "copper",
  expired: "rose",
  unavailable: "neutral",
};

const PRESETS = [
  { id: "model", label: "Model & account (OpenAI-compatible)" },
  { id: "workspace", label: "Workspace selector (activity / routines / fleet)" },
  { id: "mcp", label: "Reviewed read-only MCP connector" },
  { id: "event", label: "Inbound signed event (Slack / Email / Webhook)" },
] as const;

/**
 * Owner connection management: shows Available, Needs setup, Connected, Expired,
 * and Unavailable connections with explicit test, save, and revoke flows.
 * A connection is an account or resource descriptor, never a grant.
 */
export function AgentConnections({ agent, page }: HomeProps) {
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const submitAgent = useStore((s) => s.submitAgent);
  const openSettings = useStore((s) => s.openSettings);
  const isLocalHost = useStore((s) => s.state?.agentFeatures?.hostId === page.hostId);
  const [connections, setConnections] = useState<AgentConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<(typeof PRESETS)[number]["id"]>("workspace");
  const [label, setLabel] = useState("");
  const [account, setAccount] = useState("");
  const [modelName, setModelName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [credRef, setCredRef] = useState("");
  const [wsKind, setWsKind] = useState<"activity" | "routine" | "fleet" | "session" | "artifact">("activity");
  const [projectCwd, setProjectCwd] = useState("");
  const [recordIdsText, setRecordIdsText] = useState("");
  const [mcpCapability, setMcpCapability] = useState("mcp.feed");
  const [mcpOperation, setMcpOperation] = useState("");
  const [mcpSchemaDigest, setMcpSchemaDigest] = useState("");
  const [mcpArgsText, setMcpArgsText] = useState("{}");
  const [eventPreset, setEventPreset] = useState<"slack" | "email" | "webhook">("webhook");
  const [eventSender, setEventSender] = useState("");
  const [eventChannel, setEventChannel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Select stable store reference (NEVER allocate a new array inside a Zustand 5 selector!)
  const rawProjects = useStore((s) => s.state?.projects);
  const projects = useMemo(() => (rawProjects ?? []).map((p) => p.project.path), [rawProjects]);
  const nonPrivateSessions = useMemo(
    () => (rawProjects ?? []).flatMap((p) => p.sessions).filter((s) => !s.private && s.sessionId !== null && s.mode === "rpc-ui"),
    [rawProjects],
  );

  async function refresh() {
    setLoading(true);
    try {
      const res = await fetchAgentPage(agent.hostId, { page: "connections", limit: 50 });
      setConnections(res.connections ?? []);
    } catch {
      setConnections([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, [agent.hostId, page.seq]);

  async function saveConnection(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    const id = crypto.randomUUID();
    let descriptor: Record<string, unknown>;
    if (kind === "model") {
      descriptor = {
        type: "model",
        label: label.trim() || `${account.trim()} (${modelName.trim()})`,
        account: account.trim(),
        model: modelName.trim(),
        endpoint: endpoint.trim(),
        credentialRef: credRef.trim(),
        inputMicroUsdPerMillion: null,
        outputMicroUsdPerMillion: null,
        maxTokens: 2048,
      };
    } else if (kind === "workspace") {
      const recordIds = recordIdsText.split(",").map((s) => s.trim()).filter(Boolean);
      descriptor = {
        type: "workspace",
        label: label.trim() || `Workspace ${wsKind}`,
        kind: wsKind,
        recordIds,
        ...(wsKind === "activity" && projectCwd ? { projectCwd } : {}),
        lookbackDays: 7,
      };
    } else if (kind === "mcp") {
      let parsedArgs: Record<string, unknown> = {};
      try {
        const raw = JSON.parse(mcpArgsText.trim() || "{}");
        if (raw && typeof raw === "object" && !Array.isArray(raw)) parsedArgs = raw as Record<string, unknown>;
      } catch {
        setError("MCP arguments must be a valid JSON object.");
        return;
      }
      descriptor = {
        type: "mcp",
        label: label.trim(),
        capability: mcpCapability,
        endpoint: endpoint.trim(),
        accountId: account.trim() || "default",
        credentialRef: credRef.trim(),
        reviewedReadOnly: true,
        operation: mcpOperation.trim(),
        schemaDigest: mcpSchemaDigest.trim(),
        arguments: parsedArgs,
      };
    } else {
      descriptor = {
        type: "event",
        label: label.trim() || `Inbound ${eventPreset} source`,
        preset: eventPreset,
        accountId: account.trim() || "default",
        sender: eventSender.trim() || "verified",
        channelOrMailbox: eventChannel.trim() || "default",
      };
    }
    setBusyId(id);
    try {
      const receipt = await submitAgent(
        agentCommand(null, { kind: "configureConnection", action: "save", id, descriptor: JSON.stringify(descriptor) }, 0),
        agent.hostId,
      );
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Could not save connection.");
      } else {
        setFeedback("Connection saved on owner. No grants were created automatically.");
        setAdding(false);
        setLabel("");
        setEndpoint("");
        setCredRef("");
        await refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save connection.");
    } finally {
      setBusyId(null);
    }
  }

  async function testConnection(conn: AgentConnection) {
    setBusyId(conn.id);
    setError(null);
    setFeedback(null);
    try {
      const receipt = await submitAgent(
        agentCommand(null, { kind: "configureConnection", action: "test", id: conn.id }, conn.revision),
        agent.hostId,
      );
      if (receipt.status === "accepted") setFeedback(receipt.reason ?? "Connection verified.");
      else setError(receipt.reason ?? "Connection check failed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection test failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function revokeConnection(conn: AgentConnection) {
    setBusyId(conn.id);
    setError(null);
    setFeedback(null);
    try {
      const receipt = await submitAgent(
        agentCommand(null, { kind: "configureConnection", action: "revoke", id: conn.id }, conn.revision),
        agent.hostId,
      );
      if (receipt.status === "accepted") {
        setFeedback("Connection disconnected and job-owned grants fenced.");
        await refresh();
      } else {
        setError(receipt.reason ?? "Could not disconnect.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect.");
    } finally {
      setBusyId(null);
    }
  }

  const brokerModels = page.models.filter((m) => m.source !== "omp");
  const ompCount = page.ompModelCount ?? 0;
  const totalCount = ompCount + brokerModels.length;

  return (
    <section className={`${sectionCard} space-y-3`} aria-label="Owner connections">
      <div className={row}>
        <h3 className={`${heading} mr-auto`}>Connections &amp; accounts</h3>
        <Button size="xs" variant={adding ? "ghost" : "outline"} onClick={() => setAdding(!adding)}>
          {adding ? "Cancel" : "Add connection"}
        </Button>
      </div>
      <p className={hint}>
        Host-level accounts and read-only selectors. Credentials stay sealed in the owner’s key store; a connection never grants access on its own.
      </p>

      <div className={`${subCard} space-y-2 text-xs`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-ink">Available models ({totalCount})</span>
          {isLocalHost && (
            <button
              type="button"
              onClick={() => openSettings("providers")}
              className="text-xs text-iris hover:underline"
            >
              Settings → Providers
            </button>
          )}
        </div>
        <p className="text-ink-dim">
          {ompCount > 0
            ? `${ompCount} standard omp ${ompCount === 1 ? "model" : "models"} available from this host’s configured providers.`
            : "No standard omp models configured on this host yet."}
        </p>
        {brokerModels.length > 0 && (
          <Disclosure
            className="border-t border-line-soft pt-2"
            summary={<span className="text-xs font-medium text-ink-mid">Isolated broker accounts ({brokerModels.length})</span>}
          >
            <ul className="mt-1.5 space-y-1 text-ink-mid">
              {brokerModels.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-ink">{m.account} · {m.model}</span>
                  <span className="shrink-0 text-[11px] text-ink-dim">
                    {m.inputMicroUsdPerMillion !== null ? "Priced" : "Price unknown"}
                  </span>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
      </div>

      {adding && (
        <form onSubmit={(e) => void saveConnection(e)} className={`${subCard} space-y-2.5 text-xs`}>
          <label className="grid gap-1 font-medium text-ink-mid">
            Connection family
            <select className={field} value={kind} onChange={(e) => setKind(e.target.value as (typeof PRESETS)[number]["id"])}>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 font-medium text-ink-mid">
            Label
            <input className={field} required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Work OpenAI or Project activity" />
          </label>
          {kind === "model" && (
            <>
              <label className="grid gap-1 font-medium text-ink-mid">
                Account name
                <input className={field} required value={account} onChange={(e) => setAccount(e.target.value)} placeholder="OpenAI" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Exact model ID
                <input className={field} required value={modelName} onChange={(e) => setModelName(e.target.value)} placeholder="gpt-4.1-mini" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Chat completions URL (HTTPS or 127.0.0.1)
                <input className={field} required value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://api.openai.com/v1/chat/completions" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Provider key reference (env alias in owner key store, never raw secret)
                <input className={field} required value={credRef} onChange={(e) => setCredRef(e.target.value)} placeholder="OPENAI_API_KEY" />
              </label>
            </>
          )}
          {kind === "workspace" && (
            <>
              <label className="grid gap-1 font-medium text-ink-mid">
                Projection kind
                <select className={field} value={wsKind} onChange={(e) => setWsKind(e.target.value as "activity" | "routine" | "fleet" | "session" | "artifact")}>
                  <option value="activity">Project activity (max 7-day lookback)</option>
                  <option value="session">Selected non-private session excerpts</option>
                  <option value="artifact">Selected artifact summary</option>
                  <option value="routine">Routine status summary</option>
                  <option value="fleet">Fleet machine status</option>
                </select>
              </label>
              {wsKind === "activity" && (
                <label className="grid gap-1 font-medium text-ink-mid">
                  Registered project
                  <select className={field} value={projectCwd} onChange={(e) => setProjectCwd(e.target.value)}>
                    <option value="">Choose a project</option>
                    {projects.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>
              )}
              {wsKind === "session" && (
                <label className="grid gap-1 font-medium text-ink-mid">
                  Non-private session
                  <select className={field} value={recordIdsText} onChange={(e) => setRecordIdsText(e.target.value)}>
                    <option value="">Choose a session</option>
                    {nonPrivateSessions.map((s) => (
                      <option key={s.sessionId!} value={s.sessionId!}>{s.title || s.sessionId!.slice(0, 8)}</option>
                    ))}
                  </select>
                </label>
              )}
              {wsKind === "artifact" && (
                <label className="grid gap-1 font-medium text-ink-mid">
                  Artifact ID
                  <input className={field} required value={recordIdsText} onChange={(e) => setRecordIdsText(e.target.value)} placeholder="Artifact UUID" />
                </label>
              )}
            </>
          )}
          {kind === "mcp" && (
            <>
              <label className="grid gap-1 font-medium text-ink-mid">
                Named capability
                <select className={field} value={mcpCapability} onChange={(e) => setMcpCapability(e.target.value)}>
                  <option value="mcp.feed">Price / Release feeds (mcp.feed)</option>
                  <option value="mcp.mail">Mailbox read-only (mcp.mail)</option>
                  <option value="mcp.calendar">Calendar read-only (mcp.calendar)</option>
                  <option value="mcp.code">PRs / Issues / CI (mcp.code)</option>
                  <option value="mcp.chat">Channels read-only (mcp.chat)</option>
                  <option value="mcp.docs">Docs read-only (mcp.docs)</option>
                  <option value="mcp.search">Search / Research (mcp.search)</option>
                  <option value="mcp.monitoring">Alerts / Health (mcp.monitoring)</option>
                  <option value="mcp.cloud">Cloud costs / Billing (mcp.cloud)</option>
                </select>
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Streamable HTTP MCP endpoint
                <input className={field} required value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://mcp.example.com" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Account ID
                <input className={field} required value={account} onChange={(e) => setAccount(e.target.value)} placeholder="work-account" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Credential reference (owner key store alias: OMP_UI_AGENT_MCP_*)
                <input className={field} required value={credRef} onChange={(e) => setCredRef(e.target.value)} placeholder="OMP_UI_AGENT_MCP_GITHUB" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Verified read-only operation name
                <input className={field} required value={mcpOperation} onChange={(e) => setMcpOperation(e.target.value)} placeholder="list_issues" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Pinned schema SHA-256 digest
                <input className={field} required value={mcpSchemaDigest} onChange={(e) => setMcpSchemaDigest(e.target.value)} placeholder="64-character hex digest" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Fixed read-only JSON arguments
                <input className={field} value={mcpArgsText} onChange={(e) => setMcpArgsText(e.target.value)} placeholder='{"limit":10}' />
              </label>
            </>
          )}
          {kind === "event" && (
            <>
              <label className="grid gap-1 font-medium text-ink-mid">
                Event source preset
                <select className={field} value={eventPreset} onChange={(e) => setEventPreset(e.target.value as "slack" | "email" | "webhook")}>
                  <option value="webhook">Signed webhook</option>
                  <option value="slack">Slack inbound event</option>
                  <option value="email">Email inbound event</option>
                </select>
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Account ID
                <input className={field} required value={account} onChange={(e) => setAccount(e.target.value)} placeholder="inbound-slack" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Verified sender
                <input className={field} required value={eventSender} onChange={(e) => setEventSender(e.target.value)} placeholder="alerts@example.com" />
              </label>
              <label className="grid gap-1 font-medium text-ink-mid">
                Channel or mailbox
                <input className={field} required value={eventChannel} onChange={(e) => setEventChannel(e.target.value)} placeholder="#ops or inbox" />
              </label>
            </>
          )}
          <div className={row}>
            <Button type="submit" size="xs" variant="solid" disabled={busyId !== null}>Save connection</Button>
          </div>
        </form>
      )}

      {loading && <p className={hint}>Loading connections…</p>}
      {!loading && connections.length > 0 && (
        <ul className="space-y-2">
          {connections.map((c) => {
            const status = c.status ?? (c.disabledAt ? "unavailable" : "connected");
            return (
              <li key={c.id} className={`${subCard} space-y-2`}>
                <div className={row}>
                  <span className="mr-auto min-w-0 truncate text-xs font-semibold text-ink">{c.label}</span>
                  <Chip tone={STATUS_TONE[status]}>{formatStatusLabel(status)}</Chip>
                </div>
                <p className="text-[11px] text-ink-dim">
                  {formatStatusLabel(c.kind)} · <code className="font-mono text-ink-faint">{c.accountRef}</code>
                </p>
                {c.disabledAt === null && (
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="xs" variant="ghost" disabled={busyId === c.id} onClick={() => void testConnection(c)}>
                      Test
                    </Button>
                    <Button size="xs" tone="rose" variant="ghost" disabled={busyId === c.id} onClick={() => void revokeConnection(c)}>
                      Disconnect
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {feedback && <p role="status" className="text-xs text-signal">{feedback}</p>}
      {error && <p role="alert" className="text-xs text-rose">{error}</p>}
    </section>
  );
}

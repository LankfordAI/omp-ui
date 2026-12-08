import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_MCP_KEY } from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { Label } from "../ui";
import { CommitField, layerBadge } from "./rows";

const EMPTY_ROSTER: string[] = [];

/** The record value of one entry, or {} when unset/not a record. */
function recordOf(value: OmpSettingValue | undefined): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

/** The server names one entry lists; upstream splits a hand-written CSV string too. */
function namesOf(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return items
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * How omp reads one entry (upstream parseAgentMcp), back to field text. An
 * absent key is the only blank: every stored value renders something, so the
 * documented empty-box clear always starts from a field that differs from it.
 * `true` means every server and a list/CSV names servers; anything else —
 * including an empty list or a bare comma, which upstream also reads as no
 * servers — shows as `none`.
 */
function displayOf(raw: unknown): string {
  if (raw === undefined) return "";
  if (raw === true) return "*";
  if (raw === false) return "none";
  const names = namesOf(raw);
  return names.length > 0 ? names.join(", ") : "none";
}

/**
 * The omp page's "Per-agent MCP access" section (omp 19.4.9, issue #1622,
 * upstream #8599): `task.agentMcp`, the per-agent record choosing which MCP
 * servers each subagent's sessions see without unpacking the agent definition.
 * Upstream parses an entry as `"*"` (or `true`) = every server, `"none"` (or
 * `false`) = none, otherwise a list (or comma-separated text) of server names;
 * a named server the parent does not have is simply unknown to omp and warned
 * about there. Agents without an entry keep their frontmatter `mcp:`.
 *
 * Global layer only: `omp config set` REPLACES the record, so every write
 * spreads the whole global record back (ADR-0031) — from `globalValue`, never
 * the effective value, so a project layer's entries are not baked into the
 * global file. An empty draft removes the agent's key, restoring its
 * frontmatter. A CSV draft commits as a string array; an unchanged entry is
 * not an edit. The rows come from the discovered agent roster; stored keys for
 * agents off the roster (renamed or hand-written) render below it. An older
 * omp publishes no entry, so the section stays hidden.
 */
export function AgentMcpSection({
  entry,
  pendingKey,
  commit,
}: {
  /** The task.agentMcp snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const roster = useStore((s) => s.state?.agentRoster ?? EMPTY_ROSTER);
  if (entry === undefined) return null;

  const record = recordOf(entry.globalValue);
  const pendingWrite = pendingKey === TASK_AGENT_MCP_KEY;

  const pick = (agent: string, raw: string): void => {
    const value = raw.trim();
    // An unchanged draft is not an edit; CommitField guarantees the draft
    // differs from `current`, so only a whitespace-collapse needs guarding.
    if (value === displayOf(record[agent])) return;
    const merged: Record<string, unknown> = { ...record };
    if (value === "") delete merged[agent];
    else if (value === "*" || value === "none") merged[agent] = value;
    else {
      // Names commit as a list; a draft that parses to no names at all (a bare
      // comma) commits as `none`, which is what upstream reads it as and what
      // the field shows back.
      const names = namesOf(value);
      merged[agent] = names.length > 0 ? names : "none";
    }
    commit(TASK_AGENT_MCP_KEY, merged);
  };

  const agents = [...roster];
  for (const stored of Object.keys(record)) {
    if (!agents.includes(stored)) agents.push(stored);
  }

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>Per-agent MCP access</Label>
        {layerBadge(entry.layer)}
      </div>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Per-agent entries for task.agentMcp (omp 19.4.9+): the agent gets only the MCP servers named here (comma-separated), or every server with * and none with none. The entry replaces the agent definition&apos;s mcp: frontmatter; agents without an entry keep theirs, and an empty box clears the agent&apos;s entry back to its frontmatter. Names outside the session&apos;s MCP servers are ignored by omp. Edits write the global layer; changes apply to sessions started afterwards.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {agents.map((agent) => (
          <div key={agent} className="flex items-center gap-3 py-1.5">
            <span className="w-32 shrink-0 truncate font-mono text-xs text-ink-mid" title={agent}>
              {agent}
            </span>
            <CommitField
              current={displayOf(record[agent])}
              kind="text"
              label={`MCP servers for ${agent}`}
              placeholder="*"
              disabled={pendingWrite}
              className="w-56 font-mono"
              onCommit={(raw) => pick(agent, raw)}
            />
          </div>
        ))}
      </div>
      {agents.length === 0 && (
        <p className="mt-1.5 text-sm text-ink-faint">No agents discovered yet — focus a running session or refresh the roster from Subagent models.</p>
      )}
    </section>
  );
}

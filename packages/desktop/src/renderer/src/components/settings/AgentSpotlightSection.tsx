import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY } from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { Label } from "../ui";
import { FIELD, layerBadge } from "./rows";

const EMPTY_ROSTER: string[] = [];

type SpotlightChoice = "" | "true" | "false";

/** The record value of one entry, or {} when unset/not a record. */
function recordOf(value: OmpSettingValue | undefined): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function isChoice(value: unknown): value is boolean | null {
  return value === null || typeof value === "boolean";
}

/**
 * omp's per-agent Spotlight overrides (omp 19.8.13, issue #1904, upstream
 * #24102): `task.agentSpotlightOverrides`, an exact-agent-name → true/false
 * record (null clears a lower layer) outranking PI_SPOTLIGHT_EXPERIMENT and
 * not inherited by the agent's own children. `false` gives plain tool results,
 * judge-based `find` ranking, and no Spotlight compaction.
 *
 * Global layer only (ADR-0031): `omp config set` REPLACES the record, so every
 * write spreads the whole global record from `globalValue` — never the
 * effective merged value, so project entries are not baked into global config.
 * Inherit removes the agent's key. Roster rows come from the discovered agent
 * roster; stored keys off-roster render below it. An older omp publishes no
 * entry, so the section stays hidden.
 */
export function AgentSpotlightSection({
  entry,
  pendingKey,
  commit,
}: {
  /** The task.agentSpotlightOverrides snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const roster = useStore((s) => s.state?.agentRoster ?? EMPTY_ROSTER);
  if (entry === undefined) return null;

  const record = recordOf(entry.globalValue);
  const pendingWrite = pendingKey === TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY;

  const pick = (agent: string, next: SpotlightChoice): void => {
    const merged: Record<string, unknown> = { ...record };
    // "" (Inherit) clears the entry (including a null layer-clearing marker);
    // an unchanged selection is not an edit.
    if (next === "") {
      if (!(agent in record)) return;
      delete merged[agent];
    } else {
      if (record[agent] === (next === "true")) return;
      merged[agent] = next === "true";
    }
    commit(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY, merged);
  };

  const agents = [...roster];
  for (const stored of Object.keys(record)) {
    if (!agents.includes(stored)) agents.push(stored);
  }

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>Per-agent Spotlight</Label>
        {layerBadge(entry.layer)}
      </div>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Per-agent entries for task.agentSpotlightOverrides (omp 19.8.13+): exact subagent name matching only — On (Spotlight) or Off (plain results, judge-based find ranking, no Spotlight compaction) outranks PI_SPOTLIGHT_EXPERIMENT and is not inherited by the agent&apos;s own children. Inherit clears the agent&apos;s entry, including a null lower-layer clearing marker. This editor shows and writes the global layer only; a project-layer setting for this key still outranks it and is not editable here. Changes apply to sessions started afterwards.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {agents.map((agent) => (
          <div key={agent} className="flex items-center gap-3 py-1.5">
            <span className="w-32 shrink-0 truncate font-mono text-xs text-ink-mid" title={agent}>
              {agent}
            </span>
            {isChoice(record[agent]) || !(agent in record) ? (
              <>
                <select
                  aria-label={`Spotlight for ${agent}`}
                  value={record[agent] === true ? "true" : record[agent] === false ? "false" : ""}
                  disabled={pendingWrite}
                  onChange={(event) => pick(agent, event.target.value as SpotlightChoice)}
                  className={FIELD}
                >
                  <option value="">Inherit</option>
                  <option value="true">On (Spotlight)</option>
                  <option value="false">Off (plain results)</option>
                </select>
                {record[agent] === null && (
                  <button
                    type="button"
                    className="font-mono text-xs text-ink-faint underline decoration-dotted"
                    disabled={pendingWrite}
                    title={`Click to clear ${agent}'s null clearing marker`}
                    onClick={() => pick(agent, "")}
                  >
                    Clear marker ✕
                  </button>
                )}
              </>
            ) : (
              // A stored value outside boolean|null: remove-only so the bad
              // entry can be cleared in memory. Upstream rejects non-boolean
              // overrides during settings initialization, so a rejected
              // config.yml yields a failed snapshot with no entries and no
              // editor to click.
              <button
                type="button"
                className="font-mono text-xs text-ink-faint underline decoration-dotted"
                disabled={pendingWrite}
                title={`Click to clear ${agent}'s stored override`}
                onClick={() => pick(agent, "")}
              >
                {JSON.stringify(record[agent])} ✕
              </button>
            )}
          </div>
        ))}
      </div>
      {agents.length === 0 && (
        <p className="mt-1.5 text-sm text-ink-faint">No agents discovered yet — focus a live session or refresh the roster from Subagent models.</p>
      )}
    </section>
  );
}

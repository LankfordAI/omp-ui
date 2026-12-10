import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_CACHE_RETENTION_KEY } from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { Label } from "../ui";
import { FIELD, layerBadge } from "./rows";

const EMPTY_ROSTER: string[] = [];

/**
 * omp's prompt-cache retention tiers, transcribed from upstream
 * `packages/coding-agent/src/config/cache-retention.ts` at v19.4.10
 * (CACHE_RETENTION_SETTING_VALUES). A record value publishes no option list
 * through `omp config list`, so — the way EffortCeilingsSection curates its
 * effort names — the tiers are transcribed here; omp validates the write
 * anyway and a stored value outside today's list still renders (remove-only)
 * so an omp that grows a tier loses no escape hatch.
 */
const CACHE_RETENTION_TIERS = ["auto", "short", "long", "none"] as const;
type CacheRetentionTier = (typeof CACHE_RETENTION_TIERS)[number];

function isTier(value: unknown): value is CacheRetentionTier {
  return typeof value === "string" && (CACHE_RETENTION_TIERS as readonly string[]).includes(value);
}

/** The record value of one entry, or {} when unset/not a record. */
function recordOf(value: OmpSettingValue | undefined): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

/**
 * The omp page's "Per-agent cache retention" section (omp 19.4.10, issue
 * #1666, upstream #22154): `task.agentCacheRetentionOverrides`, the sparse
 * exact-agent-name record overriding `providers.cacheRetention` for agents
 * spawned by task/eval dispatch — `reviewer: short` keeps that agent on 5m
 * cache entries while the parent stays on `auto`. The entry applies to that
 * agent's requests and cache warming, survives a cold revive, and is not
 * inherited: the agent's own children resolve against the root session's
 * value.
 *
 * Global layer only, like the other record writers (ADR-0031): `omp config
 * set` REPLACES the record, so every write spreads the whole global record
 * back from `globalValue` — never the effective value, so a project layer's
 * entries are not baked into the global file. "Inherit" removes the agent's
 * key, restoring the root session's tier. The rows come from the discovered
 * agent roster; stored keys for agents off the roster (renamed or
 * hand-written) render below it. An older omp publishes no entry, so the
 * section stays hidden.
 */
export function AgentCacheRetentionSection({
  entry,
  pendingKey,
  commit,
}: {
  /** The task.agentCacheRetentionOverrides snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const roster = useStore((s) => s.state?.agentRoster ?? EMPTY_ROSTER);
  if (entry === undefined) return null;

  const record = recordOf(entry.globalValue);
  const pendingWrite = pendingKey === TASK_AGENT_CACHE_RETENTION_KEY;

  const pick = (agent: string, tier: CacheRetentionTier | ""): void => {
    const merged: Record<string, unknown> = { ...record };
    // "" (Inherit) clears the entry; an unchanged selection is not an edit.
    if (tier === "") {
      if (!(agent in record)) return;
      delete merged[agent];
    } else {
      if (record[agent] === tier) return;
      merged[agent] = tier;
    }
    commit(TASK_AGENT_CACHE_RETENTION_KEY, merged);
  };

  const agents = [...roster];
  for (const stored of Object.keys(record)) {
    if (!agents.includes(stored)) agents.push(stored);
  }

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>Per-agent cache retention</Label>
        {layerBadge(entry.layer)}
      </div>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Per-agent entries for task.agentCacheRetentionOverrides (omp 19.4.10+): the named agent&apos;s provider prompt-cache tier — auto keeps provider defaults, short forces 5-minute entries, long uses 1-hour entries where supported, none disables caching — while other sessions keep the global providers.cacheRetention. The entry covers that agent&apos;s cache warming and survives a cold revive, and its own children keep the root session&apos;s tier. Inherit clears the agent&apos;s entry. Edits write the global layer; changes apply to sessions started afterwards.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {agents.map((agent) => (
          <div key={agent} className="flex items-center gap-3 py-1.5">
            <span className="w-32 shrink-0 truncate font-mono text-xs text-ink-mid" title={agent}>
              {agent}
            </span>
            {isTier(record[agent]) || !(agent in record) ? (
              <select
                aria-label={`Cache retention for ${agent}`}
                value={isTier(record[agent]) ? record[agent] : ""}
                disabled={pendingWrite}
                onChange={(event) => pick(agent, event.target.value as CacheRetentionTier | "")}
                className={FIELD}
              >
                <option value="">Inherit</option>
                {CACHE_RETENTION_TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {tier}
                  </option>
                ))}
              </select>
            ) : (
              // A stored tier outside today's list: remove-only, like the
              // effort-ceiling section's unknown levels.
              <button
                type="button"
                className="font-mono text-xs text-ink-faint underline decoration-dotted"
                disabled={pendingWrite}
                title={`omp drops this value when it compiles the record — click to clear ${agent}'s entry`}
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

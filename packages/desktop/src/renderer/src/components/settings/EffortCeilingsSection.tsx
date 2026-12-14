import { useState } from "react";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  TASK_EFFORT_CEILINGS_SETTING_GROUP,
  TASK_MAX_EFFORT_BY_MODEL_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { Button, Label } from "../ui";
import { CommitField, FIELD, layerBadge } from "./rows";

/**
 * omp's thinking levels, least to most intensive (upstream
 * `packages/catalog/src/effort.ts` THINKING_EFFORTS, transcribed at v19.6.0).
 * A record value publishes no option list through `omp config list`, so — the
 * way PAUSED_PROVIDER_SPECS curates its roster — the effort names are
 * transcribed here; omp validates the write anyway and an unknown effort
 * entry is dropped upstream when the ceilings are compiled.
 */
const EFFORT_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;
type EffortLevel = (typeof EFFORT_LEVELS)[number];

function isEffort(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

/**
 * The omp page's "Subagent effort ceilings" section (omp 19.4.3, issue #1576,
 * upstream #16728): `task.maxEffortByModel`, the per-model record that caps a
 * subagent's thinking effort — model-selector substring (matched case-
 * insensitively against `provider/id`) → effort ceiling. The longest matching
 * key wins; a value above `task.maxEffort` has no effect; retry fallbacks of
 * a matched model inherit its ceiling too.
 *
 * Global layer only, like the other record writers (ADR-0031): `omp config
 * set` REPLACES the record, so every write spreads the whole global record
 * back from `globalValue` — never the effective value, so a project layer's
 * entries are not baked into the global file. An empty pattern draft is not an
 * edit; Remove deletes the key. An older omp publishes no entry, so the
 * section stays hidden.
 */
export function EffortCeilingsSection({
  entry,
  pendingKey,
  commit,
}: {
  /** The task.maxEffortByModel snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const [draftEffort, setDraftEffort] = useState<EffortLevel>("medium");

  if (entry === undefined) return null;

  // entry.globalValue is unvalidated JSON from omp; a non-record or a
  // non-effort member degrades: the record reads empty, and a stored value
  // outside today's effort list still renders (remove-only) so an omp that
  // grows a level loses no escape hatch.
  const record =
    typeof entry.globalValue === "object" && entry.globalValue !== null && !Array.isArray(entry.globalValue)
      ? (entry.globalValue as Record<string, unknown>)
      : {};
  const pendingWrite = pendingKey === TASK_MAX_EFFORT_BY_MODEL_KEY;

  const pick = (pattern: string, effort: EffortLevel): void => {
    if (record[pattern] === effort) return;
    commit(TASK_MAX_EFFORT_BY_MODEL_KEY, { ...record, [pattern]: effort });
  };

  const remove = (pattern: string): void => {
    const merged = { ...record };
    delete merged[pattern];
    commit(TASK_MAX_EFFORT_BY_MODEL_KEY, merged);
  };

  const add = (raw: string): void => {
    const pattern = raw.trim();
    // An empty or already-listed pattern is not an edit; commit nothing.
    if (pattern === "" || pattern in record) return;
    commit(TASK_MAX_EFFORT_BY_MODEL_KEY, { ...record, [pattern]: draftEffort });
  };

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>{TASK_EFFORT_CEILINGS_SETTING_GROUP.title}</Label>
        {layerBadge(entry.layer)}
      </div>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Per-model entries for task.maxEffortByModel (omp 19.4.3+): a case-insensitive model-selector substring (matched against provider/id) caps that model&apos;s subagent thinking effort, retry fallbacks included; the longest matching key wins and a value above task.maxEffort has no effect. Edits write the global layer.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {Object.entries(record).map(([pattern, effort]) => (
          <div key={pattern} className="flex items-center gap-3 py-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-mid" title={pattern}>
              {pattern}
            </span>
            {isEffort(effort) ? (
              <select
                aria-label={`${TASK_MAX_EFFORT_BY_MODEL_KEY} ${pattern}`}
                value={effort}
                disabled={pendingWrite}
                onChange={(event) => pick(pattern, event.target.value as EffortLevel)}
                className={FIELD}
              >
                {EFFORT_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-mono text-xs text-ink-faint" title="Effort omp drops when it compiles this record">
                {JSON.stringify(effort)}
              </span>
            )}
            <Button
              size="xs"
              variant="ghost"
              tone="rose"
              disabled={pendingWrite}
              onClick={() => remove(pattern)}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex items-center gap-3 py-1.5">
        <CommitField
          current=""
          kind="text"
          label="Add model pattern"
          placeholder="anthropic/claude"
          disabled={pendingWrite}
          className="w-56 font-mono"
          onCommit={add}
        />
        <select
          aria-label={`${TASK_MAX_EFFORT_BY_MODEL_KEY} new entry effort`}
          value={draftEffort}
          disabled={pendingWrite}
          onChange={(event) => setDraftEffort(event.target.value as EffortLevel)}
          className={FIELD}
        >
          {EFFORT_LEVELS.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

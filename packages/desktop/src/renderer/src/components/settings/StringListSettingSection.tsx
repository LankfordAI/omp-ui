import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { Button, Label } from "../ui";
import { CommitField, layerBadge } from "./rows";

/**
 * The omp page's shared editor for a config key that holds a list of plain
 * strings (the omp 19.4.3 rosters, issue #1576: mcp.allowedServers,
 * mcp.acpServers, eval.envPassthrough.names, eval.envPassthrough.prefixes).
 * ContextFilesSection established this row shape (issue #837); this is that
 * body generalized to a caller-supplied title, description and placeholder so
 * the omp 19.4.3 rosters ride one component instead of four copies.
 *
 * Every commit replaces the whole list: `omp config set` is replace-not-merge
 * for arrays, so each add/remove sends the full array — the same discipline
 * every other array and record writer on this page follows. The list is read
 * from `entry.globalValue`, never the effective value (ADR-0031): a project
 * layer may set these keys, and editing the effective list would bake its
 * entries into the global file. A project-layer roster stays visible through
 * the section's Project badge, but is not editable here — `omp config set` has
 * no project verb. The generic row would render these keys as a read-only JSON
 * span (rows.tsx), which is why they live in dedicated groups instead of
 * OMP_SETTING_GROUPS.
 */
export interface StringListRow {
  /** The snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  /** The sub-row label (omp's setting id reads best). */
  label: string;
  /** Placeholder for the add field (an example value). */
  placeholder: string;
}

export function StringListSettingSection({
  title,
  description,
  rows,
  pendingKey,
  commit,
}: {
  title: string;
  description: string;
  /** One row per key; a row whose entry is undefined (older omp) renders nothing. */
  rows: readonly StringListRow[];
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const live = rows.filter((row): row is StringListRow & { entry: OmpSettingEntry } => row.entry !== undefined);
  // An older omp publishes none of these keys: no section, like every other
  // dedicated group on this page.
  if (live.length === 0) return null;

  return (
    <section className="px-4 pt-3">
      <Label>{title}</Label>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">{description}</p>
      {live.map(({ entry, label, placeholder }) => (
        <StringListRows
          key={entry.key}
          entry={entry}
          label={label}
          placeholder={placeholder}
          pendingKey={pendingKey}
          commit={commit}
        />
      ))}
    </section>
  );
}

function StringListRows({
  entry,
  label,
  placeholder,
  pendingKey,
  commit,
}: {
  entry: OmpSettingEntry;
  label: string;
  placeholder: string;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  // The roster edited here is the GLOBAL layer's own value (ADR-0031):
  // entry.globalValue is unvalidated JSON from omp, and a non-array or
  // non-string member degrades to an empty list rather than crashing the page.
  // The effective value is deliberately not used — its project-layer entries
  // would be baked into the global file by the first add/remove.
  const items = Array.isArray(entry.globalValue)
    ? entry.globalValue.filter((v): v is string => typeof v === "string")
    : [];
  const pendingWrite = pendingKey === entry.key;

  const add = (raw: string): void => {
    const trimmed = raw.trim();
    // An empty or already-listed draft is not an edit; commit nothing.
    if (trimmed === "" || items.includes(trimmed)) return;
    commit(entry.key, [...items, trimmed]);
  };

  const remove = (item: string): void => {
    commit(
      entry.key,
      items.filter((i) => i !== item),
    );
  };

  return (
    <div className="mt-2">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs text-ink-mid" title={entry.key}>
          {label}
        </span>
        {layerBadge(entry.layer)}
      </div>
      <div className="mt-1 divide-y divide-line-soft">
        {items.map((item) => (
          <div key={item} className="flex items-center gap-3 py-1.5">
            <span className="min-w-0 truncate font-mono text-xs text-ink-mid" title={item}>
              {item}
            </span>
            <Button
              size="xs"
              variant="ghost"
              tone="rose"
              className="ml-auto"
              disabled={pendingWrite}
              onClick={() => remove(item)}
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
          label={`Add to ${entry.key}`}
          placeholder={placeholder}
          disabled={pendingWrite}
          className="w-56 font-mono"
          onCommit={add}
        />
      </div>
    </div>
  );
}

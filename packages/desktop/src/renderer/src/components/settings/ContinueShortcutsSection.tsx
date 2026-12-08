import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { INPUT_CONTINUE_SHORTCUTS_KEY } from "@omp-ui/core/omp-settings-keys";
import { Label, Switch } from "../ui";
import { Row, layerBadge } from "./rows";

/** The two shortcuts omp 19.4.8 ships (upstream CONTINUE_SHORTCUTS): config
 *  validation rejects any other member, so these rows are the whole contract. */
const SHORTCUTS = [".", "c"] as const;

/**
 * The omp page's continue-shortcut editor (issue #1616): `input.continueShortcuts`
 * (omp 19.4.8, upstream #22034) decides which submitted texts — exactly `.` or
 * `c` — resume the agent instead of sending a message. The generic row would
 * render the array as a read-only JSON span (rows.tsx), so this section owns
 * two switches mapping to the array. Every commit replaces the whole array
 * (`omp config set` is replace-not-merge) and is built from the GLOBAL layer's
 * own value, never the effective one (ADR-0031): a project layer may set the
 * key, and editing the effective list would bake its entries into the global
 * file. Members outside `.`/`c` cannot exist — omp's config validation rejects
 * them — so toggling reconstructs the array from the two switches. An omp that
 * predates the key publishes nothing, hiding the section entirely.
 */
export function ContinueShortcutsSection({
  entry,
  pendingKey,
  commit,
}: {
  /** The input.continueShortcuts snapshot entry; undefined when omp predates it. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  if (entry === undefined) return null;

  if (entry.type !== "array") {
    // A future omp may reshape it into something these switches cannot model;
    // show the raw value rather than guess a writer (ProvidersPage discipline).
    return (
      <section className="px-4 pt-3">
        <Label>Continue shortcuts</Label>
        <div className="mt-1 divide-y divide-line-soft">
          <Row
            title={INPUT_CONTINUE_SHORTCUTS_KEY}
            hint={entry.description}
            badge={layerBadge(entry.layer)}
          >
            <span className="max-w-56 truncate font-mono text-xs text-ink-mid" title={entry.key}>
              {entry.value === undefined ? "—" : JSON.stringify(entry.value)}
            </span>
          </Row>
        </div>
      </section>
    );
  }

  // entry.globalValue is unvalidated JSON from omp; a non-array degrades to
  // the documented default rather than crashing the page.
  const items = Array.isArray(entry.globalValue)
    ? entry.globalValue.filter((v): v is string => typeof v === "string")
    : [...SHORTCUTS];
  const pending = pendingKey === entry.key;

  const toggle = (shortcut: string, on: boolean): void => {
    const next = SHORTCUTS.filter((s) => (s === shortcut ? on : items.includes(s)));
    commit(entry.key, next);
  };

  return (
    <section className="px-4 pt-3">
      <Label>Continue shortcuts</Label>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Submitting exactly one of these resumes the agent without sending a message.
        Unselected ones are sent as normal messages. Affects PTY/terminal tabs, the
        browser relay&apos;s side panel, and standalone CLI runs — native transcript tabs
        answer through omp-ui&apos;s own composer, which sends everything. Edits write the
        global layer; changes apply to sessions started afterwards.
      </p>
      <div className="mt-1 divide-y divide-line-soft">
        {SHORTCUTS.map((shortcut) => (
          <Row
            key={shortcut}
            title={`Continue on “${shortcut}”`}
            hint={
              // Upstream's own per-option caveat for `c`, which omp's shared
              // row description cannot carry.
              shortcut === "c"
                ? "While a /guided-goal interview asks questions, c is sent as a normal reply instead."
                : entry.description
            }
            badge={layerBadge(entry.layer)}
          >
            <Switch
              on={items.includes(shortcut)}
              onChange={(next) => toggle(shortcut, next)}
              label={`Continue on ${shortcut}`}
              disabled={pending}
            />
          </Row>
        ))}
      </div>
    </section>
  );
}

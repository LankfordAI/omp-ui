import { useState } from "react";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  TOOL_INTERCEPTOR_RULES_KEY,
  TOOL_INTERCEPTOR_SETTING_GROUP,
} from "@omp-ui/core/omp-settings-keys";
import { backend, displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { Button, Label } from "../ui";
import { FIELD, Row, SettingControl, layerBadge } from "./rows";

/** A JSON value as omp's rule loader reads one element: a plain object. */
function isRuleObject(item: unknown): item is Record<string, unknown> {
  return typeof item === "object" && item !== null && !Array.isArray(item);
}

/** omp's reading of a rules value: only plain objects survive; anything else
 *  (a non-array, or nothing set) is the empty rule list. */
function rulesOf(value: OmpSettingValue | undefined): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRuleObject) : [];
}

/** Parse the editor draft against omp's rule grammar: an array of plain
 *  objects, or nothing is written. */
export function parseToolInterceptorRules(
  raw: string,
): { ok: true; rules: Record<string, unknown>[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!Array.isArray(parsed)) return { ok: false, error: "Rules must be a JSON array of rule objects." };
  for (let i = 0; i < parsed.length; i += 1) {
    if (!isRuleObject(parsed[i])) return { ok: false, error: `Rule at index ${i} must be a JSON object.` };
  }
  return { ok: true, rules: parsed as Record<string, unknown>[] };
}

/**
 * The omp page's "Tool interceptor" section (omp 19.4.1, issue #1511): the
 * `toolInterceptor.enabled` switch plus the `toolInterceptor.rules` object
 * array. The generic omp-page loop renders an array entry as a read-only JSON
 * span (rows.tsx), so this section owns an editor for it: a compact summary
 * row that expands into a JSON textarea on demand, never bloating Settings by
 * default.
 *
 * Edits parse against omp's grammar first (array of plain objects) and write
 * the whole array at the global layer — REPLACE-not-merge like every record
 * key (ADR-0031). The editor is initialized from globalValue, never the
 * effective value, so a focused project's prepended rules are not baked into
 * the global file; that project layer is surfaced as a note with the effective
 * count. Reset removes the key through `omp config reset`. Older omp publishes
 * neither entry, so the section hides itself.
 */
export function ToolInterceptorSection({
  enabledEntry,
  rulesEntry,
  pendingKey,
  commit,
  retry,
}: {
  /** The toolInterceptor.enabled snapshot entry; undefined when omp predates it. */
  enabledEntry: OmpSettingEntry | undefined;
  /** The toolInterceptor.rules snapshot entry; undefined when omp predates it. */
  rulesEntry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  retry: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (enabledEntry === undefined && rulesEntry === undefined) return null;

  const globalRules = rulesEntry === undefined ? [] : rulesOf(rulesEntry.globalValue);
  const effectiveRules = rulesEntry === undefined ? [] : rulesOf(rulesEntry.value);
  const serializedGlobal = JSON.stringify(globalRules, null, 2);
  const dirty = draft !== null && draft !== serializedGlobal;
  const parsed = draft === null ? null : parseToolInterceptorRules(draft);
  const rulesPending =
    pending || (rulesEntry !== undefined && pendingKey === rulesEntry.key);

  const saveRules = (): void => {
    if (parsed === null || !parsed.ok) return;
    setLocalError(null);
    commit(TOOL_INTERCEPTOR_RULES_KEY, parsed.rules);
    setDraft(null);
  };

  const resetRules = (): void => {
    setPending(true);
    backend.resetOmpSetting(TOOL_INTERCEPTOR_RULES_KEY).then(
      () => {
        setLocalError(null);
        setPending(false);
        setDraft(null);
        retry();
      },
      (err: unknown) => {
        setPending(false);
        setLocalError(displayMessage(err));
      },
    );
  };

  return (
    <section className="px-4 pt-3">
      <Label>{TOOL_INTERCEPTOR_SETTING_GROUP.title}</Label>
      {localError !== null && (
        <p className="mt-1 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
          {localError}
        </p>
      )}
      <div className="mt-1 divide-y divide-line-soft">
        {enabledEntry !== undefined && (
          <Row
            title={enabledEntry.key}
            hint={enabledEntry.description === "" ? undefined : enabledEntry.description}
            badge={layerBadge(enabledEntry.layer)}
          >
            <SettingControl entry={enabledEntry} pendingKey={pendingKey} commit={commit} />
          </Row>
        )}
        {rulesEntry !== undefined && (
          <Row
            title={rulesEntry.key}
            badge={layerBadge(rulesEntry.layer)}
            hint={`Interception rules matching tool calls by tool name, pattern, or path. ${globalRules.length} ${globalRules.length === 1 ? "rule" : "rules"} at the global layer. Edits write the global layer; changes apply to sessions started afterwards.`}
          >
            <Button size="xs" onClick={() => setExpanded((open) => !open)}>
              {expanded ? "Close" : "Edit JSON"}
            </Button>
          </Row>
        )}
      </div>
      {rulesEntry !== undefined && expanded && (
        <div className="mt-1.5">
          <textarea
            aria-label={`${TOOL_INTERCEPTOR_RULES_KEY} JSON`}
            spellCheck={false}
            rows={8}
            value={draft ?? serializedGlobal}
            disabled={rulesPending}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && draft !== null) {
                event.preventDefault();
                event.stopPropagation();
                setDraft(null);
              }
            }}
            className={cn(FIELD, "h-auto w-full resize-y py-1.5 font-mono text-xs leading-relaxed")}
          />
          {parsed !== null && !parsed.ok && (
            <p className="mt-1 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
              {parsed.error}
            </p>
          )}
          {rulesEntry.layer === "project" && (
            <p className="mt-1 rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-copper">
              The focused project&apos;s .omp/config.yml overrides toolInterceptor.rules to{" "}
              {effectiveRules.length} {effectiveRules.length === 1 ? "rule" : "rules"}; edits here replace the global layer.
            </p>
          )}
          <div className="mt-1.5 flex items-center gap-1.5">
            <Button size="xs" disabled={!dirty || parsed === null || !parsed.ok || rulesPending} onClick={saveRules}>
              Save rules
            </Button>
            <Button size="xs" disabled={draft === null} onClick={() => setDraft(null)}>
              Discard
            </Button>
            {rulesEntry.layer === "global" && (
              <Button size="xs" disabled={rulesPending} onClick={resetRules}>
                Reset to defaults
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

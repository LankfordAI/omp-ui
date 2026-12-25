import { useState } from "react";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  TEXT_TOOL_CALL_MODELS_SETTING_GROUP,
  TOOL_TEXT_TOOL_CALL_MODELS_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { Button, Label } from "../ui";
import { CommitField, FIELD, layerBadge } from "./rows";

/** omp expects `provider/model-id` keys: split on the first slash so model IDs
 *  containing slashes (e.g. `openrouter/anthropic/claude-3.5-sonnet`) work. */
function isValidModelKey(key: string): boolean {
  const slash = key.indexOf("/");
  return (
    slash > 0 &&
    slash < key.length - 1 &&
    !key.startsWith("/") &&
    !key.endsWith("/") &&
    !/\s/.test(key)
  );
}

/**
 * The omp page's "Text tool call models" section (omp 19.8.12, issue #1899):
 * `tools.textToolCallModels`, the global-authority-only record of
 * `provider/model-id` → boolean allow/refuse overriding `tools.textToolCalls`.
 * Allowed models can run tool calls written as plain text (including ones
 * injected by files, web pages or images), so the add form defaults to Refuse.
 *
 * Global layer only (ADR-0031): `omp config set` REPLACES the record, so every
 * write spreads `entry.globalValue` back — never `entry.value`, so a project
 * layer's entries are not baked into the global file. An older omp publishes
 * no entry, so the section stays hidden.
 */
export function TextToolCallModelsSection({
  entry,
  pendingKey,
  commit,
}: {
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const [draftAllow, setDraftAllow] = useState<"false" | "true">("false");

  if (entry === undefined) return null;

  const record =
    typeof entry.globalValue === "object" && entry.globalValue !== null && !Array.isArray(entry.globalValue)
      ? (entry.globalValue as Record<string, unknown>)
      : {};
  const pendingWrite = pendingKey === TOOL_TEXT_TOOL_CALL_MODELS_KEY;

  const pick = (modelKey: string, allow: boolean): void => {
    if (record[modelKey] === allow) return;
    commit(TOOL_TEXT_TOOL_CALL_MODELS_KEY, { ...record, [modelKey]: allow });
  };

  const remove = (modelKey: string): void => {
    const merged = { ...record };
    delete merged[modelKey];
    commit(TOOL_TEXT_TOOL_CALL_MODELS_KEY, merged);
  };

  const add = (raw: string): void => {
    const modelKey = raw.trim();
    if (!isValidModelKey(modelKey) || modelKey in record) return;
    commit(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      ...record,
      [modelKey]: draftAllow === "true",
    });
  };

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>{TEXT_TOOL_CALL_MODELS_SETTING_GROUP.title}</Label>
        {layerBadge(entry.layer)}
      </div>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Dangerous per-provider/model-id allow/refuse record over tools.textToolCalls (omp 19.8.12+): allowed models can run tool calls written as plain text, including ones injected by files, web pages or images. Hosts with known native tool calls cannot be turned on; project settings cannot set this, including edit.recoverInlineEdits. /text-tools on|off|reset|status manages the current model. Edits write the global layer.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {Object.entries(record).map(([modelKey, stored]) => (
          <div key={modelKey} className="flex items-center gap-3 py-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-mid" title={modelKey}>
              {modelKey}
            </span>
            {typeof stored === "boolean" ? (
              <select
                aria-label={`${TOOL_TEXT_TOOL_CALL_MODELS_KEY} ${modelKey}`}
                value={String(stored)}
                disabled={pendingWrite}
                onChange={(event) => pick(modelKey, event.target.value === "true")}
                className={FIELD}
              >
                <option value="true">Allow</option>
                <option value="false">Refuse</option>
              </select>
            ) : (
              <span className="font-mono text-xs text-ink-faint" title="Non-boolean value kept remove-only">
                {JSON.stringify(stored)}
              </span>
            )}
            <Button
              size="xs"
              variant="ghost"
              tone="rose"
              disabled={pendingWrite}
              onClick={() => remove(modelKey)}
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
          label="Add model (provider/model-id)"
          placeholder="Ollama/DeepSeek-V4"
          disabled={pendingWrite}
          className="w-56 font-mono"
          onCommit={add}
        />
        <select
          aria-label="Add text tool call model decision"
          value={draftAllow}
          disabled={pendingWrite}
          onChange={(event) => setDraftAllow(event.target.value === "true" ? "true" : "false")}
          className={FIELD}
        >
          <option value="false">Refuse</option>
          <option value="true">Allow</option>
        </select>
      </div>
    </section>
  );
}

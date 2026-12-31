import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogModelOption, ModelCompatState } from "@omp-ui/core/types";
import { useStore } from "../../store";
import { Button, Label } from "../ui";

const INPUT_CLASS = "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink";

type ChoiceValue = "inherit" | "true" | "false";

function stateToChoice(value: boolean | null): ChoiceValue {
  if (value === true) return "true";
  if (value === false) return "false";
  return "inherit";
}

function choiceToState(choice: ChoiceValue): boolean | null {
  if (choice === "true") return true;
  if (choice === "false") return false;
  return null;
}

/**
 * Collapsed per-model Responses compatibility override editor (#2006).
 * Reads `compat.supportsObfuscationOptOut` from the active `models.yml` /
 * `models.yaml` file and writes only the exact model override path.
 */
export function ResponsesCompatSection() {
  const readChatModels = useStore((s) => s.readChatModels);
  const readModelCompat = useStore((s) => s.readModelCompat);
  const writeModelCompat = useStore((s) => s.writeModelCompat);

  const [expanded, setExpanded] = useState(false);
  const [models, setModels] = useState<CatalogModelOption[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string>("");

  const [compatState, setCompatState] = useState<ModelCompatState | null>(null);
  const [compatLoading, setCompatLoading] = useState(false);
  const [compatError, setCompatError] = useState<string | null>(null);
  const [choice, setChoice] = useState<ChoiceValue>("inherit");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const readGenRef = useRef(0);

  const loadCatalog = useCallback(async () => {
    setCatalogStatus("loading");
    setCatalogError(null);
    try {
      const snap = await readChatModels();
      if (!snap.discovered) {
        setModels([]);
        setCatalogStatus("error");
        setCatalogError(snap.error ?? "Could not read model catalog.");
        return;
      }
      setModels(snap.models);
      setCatalogStatus("ready");
    } catch {
      setModels([]);
      setCatalogStatus("error");
      setCatalogError("Could not read model catalog.");
    }
  }, [readChatModels]);

  useEffect(() => {
    if (expanded && catalogStatus === "idle") {
      void loadCatalog();
    }
  }, [expanded, catalogStatus, loadCatalog]);

  const selectedModel = useMemo(
    () => models.find((m) => `${m.provider}\0${m.id}` === selectedKey) ?? null,
    [models, selectedKey],
  );

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.provider.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q),
    );
  }, [models, query]);

  const loadCompat = useCallback(
    async (provider: string, id: string) => {
      const gen = ++readGenRef.current;
      setCompatLoading(true);
      setCompatError(null);
      setSaveMessage(null);
      try {
        const next = await readModelCompat(provider, id);
        if (gen !== readGenRef.current) return;
        setCompatState(next);
        setChoice(stateToChoice(next.value));
      } catch (err) {
        if (gen !== readGenRef.current) return;
        setCompatState(null);
        setCompatError(err instanceof Error ? err.message : "Could not read override.");
      } finally {
        if (gen === readGenRef.current) setCompatLoading(false);
      }
    },
    [readModelCompat],
  );

  const selectedProvider = selectedModel?.provider ?? null;
  const selectedId = selectedModel?.id ?? null;

  useEffect(() => {
    if (selectedProvider === null || selectedId === null) {
      readGenRef.current += 1;
      setCompatState(null);
      setCompatError(null);
      setSaveMessage(null);
      setChoice("inherit");
      return;
    }
    void loadCompat(selectedProvider, selectedId);
  }, [selectedProvider, selectedId, loadCompat]);

  const handleSave = async () => {
    if (!selectedModel || !compatState || saving) return;
    setSaving(true);
    setCompatError(null);
    setSaveMessage(null);
    try {
      const saved = await writeModelCompat(
        selectedModel.provider,
        selectedModel.id,
        choiceToState(choice),
        compatState.revision,
      );
      setCompatState(saved);
      setChoice(stateToChoice(saved.value));
      setSaveMessage(`Saved to ${saved.file}. Relaunch existing sessions to apply.`);
      void loadCatalog();
    } catch (err) {
      setCompatError(err instanceof Error ? err.message : "Could not save override.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-line-soft p-3">
      <div className="flex items-center justify-between gap-2">
        <Label>Responses compatibility</Label>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "Hide" : "Configure"}
        </Button>
      </div>
      <p className="text-sm leading-relaxed text-ink-faint">
        Per-model override for the obfuscation opt-out flag. Affects Responses requests only; automatic behavior depends on the endpoint.
      </p>

      {expanded && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="Search provider or model"
              placeholder="Search provider or model…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={catalogStatus === "loading"}
              onClick={() => void loadCatalog()}
            >
              Reload
            </Button>
          </div>

          {catalogStatus === "loading" && (
            <p className="text-sm text-ink-faint">Loading models…</p>
          )}
          {catalogStatus === "error" && (
            <p className="text-sm text-rose">{catalogError}</p>
          )}
          {catalogStatus === "ready" && (
            <select
              aria-label="Model"
              className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink"
              value={selectedKey}
              onChange={(e) => setSelectedKey(e.target.value)}
            >
              <option value="">Select a model…</option>
              {filteredModels.map((m) => {
                const key = `${m.provider}\0${m.id}`;
                return (
                  <option key={key} value={key}>
                    {m.provider} / {m.id}
                  </option>
                );
              })}
            </select>
          )}

          {selectedModel && (
            <div className="space-y-2 border-t border-line-soft pt-3 text-sm">
              <div className="text-ink-faint">
                Catalog override:{" "}
                <span className="font-mono text-ink">
                  {selectedModel.compat?.supportsObfuscationOptOut === undefined
                    ? "inherited / unset"
                    : String(selectedModel.compat.supportsObfuscationOptOut)}
                </span>
              </div>

              {compatLoading && <p className="text-ink-faint">Reading override…</p>}
              {compatError && (
                <div className="flex items-center gap-2">
                  <p className="text-rose">{compatError}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void loadCompat(selectedModel.provider, selectedModel.id)}
                  >
                    Reload
                  </Button>
                </div>
              )}

              {compatState && !compatLoading && (
                <div className="space-y-2">
                  <p className="text-xs text-ink-faint">
                    File: <code className="font-mono">{compatState.file}</code>
                  </p>
                  <fieldset className="space-y-1.5">
                    <legend className="text-xs text-ink-faint">Exact override</legend>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="responses-compat"
                        checked={choice === "inherit"}
                        onChange={() => setChoice("inherit")}
                      />
                      <span>Inherit (delete this key)</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="responses-compat"
                        checked={choice === "true"}
                        onChange={() => setChoice("true")}
                      />
                      <span>Send opt-out (true)</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="responses-compat"
                        checked={choice === "false"}
                        onChange={() => setChoice("false")}
                      />
                      <span>Omit stream_options (false)</span>
                    </label>
                  </fieldset>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      disabled={saving || choiceToState(choice) === compatState.value}
                      onClick={() => void handleSave()}
                    >
                      {saving ? "Saving…" : "Save"}
                    </Button>
                    {saveMessage && <p className="text-xs text-ink-faint">{saveMessage}</p>}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

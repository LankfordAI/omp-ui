import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mediaRequestBlocker } from "@omp-ui/core/eval-media";
import type { MediaCatalogOption } from "@omp-ui/core/types";
import { backendFor } from "../../backend";
import {
  formatMediaRequest,
  HOSTED_MEDIA_KINDS,
  MAX_MEDIA_JSON_ROWS,
  type MediaRequestOp,
  type MediaRequestParams,
} from "../../lib/media-request";
import { findOwner, useStore } from "../../store";
import { Button, Label, Sheet } from "../ui";

const INPUT_CLASS = "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink";

const MAX_JOB_ID_LEN = 256;
const MAX_FIELD_LEN = 4096;
const MAX_INPUT_BYTES = 64 * 1024;
// eslint-disable-next-line no-control-regex
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f-\u009f]/;

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function validateJsonObject(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (utf8ByteLength(raw) > MAX_INPUT_BYTES) {
    return { ok: false, error: "Input JSON must be 64 KiB or smaller." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Input must be valid JSON." };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Input must be a plain JSON object." };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

export function MediaRequestCard({
  open,
  onClose,
  tabId,
  initialOp = "models",
  initialJobId = "",
}: {
  open: boolean;
  onClose: () => void;
  tabId: string;
  initialOp?: MediaRequestOp;
  initialJobId?: string;
}) {
  const capabilities = useStore((s) => s.rpc[tabId]?.capabilities ?? null);
  const queueComposerText = useStore((s) => s.queueComposerText);
  const instanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const blocker = mediaRequestBlocker(capabilities);

  const [op, setOp] = useState<MediaRequestOp>(initialOp);
  const [models, setModels] = useState<MediaCatalogOption[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [category, setCategory] = useState("");
  const [cursor, setCursor] = useState("");
  const [limitText, setLimitText] = useState("20");

  const [model, setModel] = useState("");
  const [jobId, setJobId] = useState(initialJobId);
  const [inputText, setInputText] = useState("{}");
  const [outputPath, setOutputPath] = useState("");
  const [wait, setWait] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const genRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setOp(initialOp);
    if (initialJobId) setJobId(initialJobId);
    setConfirmCancel(false);
    setError(null);
  }, [open, initialOp, initialJobId]);

  const loadCatalog = useCallback(async () => {
    const gen = ++genRef.current;
    setCatalogStatus("loading");
    setCatalogError(null);
    try {
      const snap = await backendFor(instanceId).readMediaCatalog(tabId);
      if (gen !== genRef.current) return;
      if (!snap.discovered) {
        setModels([]);
        setCatalogStatus("error");
        setCatalogError(snap.error ?? "Hosted media catalog unavailable.");
        return;
      }
      setModels(snap.models);
      setCatalogStatus("ready");
    } catch {
      if (gen !== genRef.current) return;
      setModels([]);
      setCatalogStatus("error");
      setCatalogError("Could not read hosted media catalog.");
    }
  }, [instanceId, tabId]);

  useEffect(() => {
    if (open && op === "models" && catalogStatus === "idle" && blocker === null) {
      void loadCatalog();
    }
  }, [open, op, catalogStatus, blocker, loadCatalog]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if (kind && m.kind !== kind) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.selector.toLowerCase().includes(q) ||
        m.kind.toLowerCase().includes(q)
      );
    });
  }, [models, search, kind]);

  const buildParams = (): MediaRequestParams | null => {
    const trimmedModel = model.trim();
    const trimmedId = jobId.trim();
    const trimmedOutput = outputPath.trim();

    if (trimmedOutput.length > MAX_FIELD_LEN) {
      setError(`Output path must be ${MAX_FIELD_LEN} characters or fewer.`);
      return null;
    }

    switch (op) {
      case "models": {
        const parsedLimit = Number(limitText);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_MEDIA_JSON_ROWS) {
          setError(`Limit must be an integer between 1 and ${MAX_MEDIA_JSON_ROWS}.`);
          return null;
        }
        return {
          op: "models",
          ...(search.trim() ? { query: search.trim() } : {}),
          ...(kind ? { kind } : {}),
          ...(category.trim() ? { category: category.trim() } : {}),
          ...(cursor.trim() ? { cursor: cursor.trim() } : {}),
          limit: parsedLimit,
        };
      }
      case "schema":
        if (!trimmedModel || trimmedModel.length > MAX_FIELD_LEN) {
          setError("Enter a valid model selector.");
          return null;
        }
        return { op: "schema", model: trimmedModel };
      case "run": {
        if (!trimmedModel || trimmedModel.length > MAX_FIELD_LEN) {
          setError("Enter a valid model selector.");
          return null;
        }
        const input = validateJsonObject(inputText);
        if (!input.ok) {
          setError(input.error);
          return null;
        }
        return {
          op: "run",
          model: trimmedModel,
          input: input.value,
          ...(trimmedOutput ? { outputPath: trimmedOutput } : {}),
        };
      }
      case "submit": {
        if (!trimmedModel || trimmedModel.length > MAX_FIELD_LEN) {
          setError("Enter a valid model selector.");
          return null;
        }
        const input = validateJsonObject(inputText);
        if (!input.ok) {
          setError(input.error);
          return null;
        }
        return { op: "submit", model: trimmedModel, input: input.value };
      }
      case "get":
        if (!trimmedId || trimmedId.length > MAX_JOB_ID_LEN || WHITESPACE_OR_CONTROL.test(trimmedId)) {
          setError("Enter a valid job ID with no spaces or control characters.");
          return null;
        }
        return {
          op: "get",
          jobId: trimmedId,
          wait,
          ...(trimmedOutput ? { outputPath: trimmedOutput } : {}),
        };
      case "cancel":
        if (!trimmedId || trimmedId.length > MAX_JOB_ID_LEN || WHITESPACE_OR_CONTROL.test(trimmedId)) {
          setError("Enter a valid job ID with no spaces or control characters.");
          return null;
        }
        if (!confirmCancel) {
          setError("Confirm that you want to cancel this hosted job.");
          return null;
        }
        return { op: "cancel", jobId: trimmedId };
    }
  };

  const handleAddToDraft = () => {
    setError(null);
    if (blocker !== null) {
      setError(blocker);
      return;
    }
    const params = buildParams();
    if (!params) return;
    queueComposerText(tabId, formatMediaRequest(params));
    onClose();
  };

  const opTabs: Array<{ id: MediaRequestOp; label: string }> = [
    { id: "models", label: "Find models" },
    { id: "schema", label: "Schema" },
    { id: "run", label: "Run" },
    { id: "submit", label: "Submit" },
    { id: "get", label: "Get" },
    { id: "cancel", label: "Cancel job" },
  ];

  return (
    <Sheet open={open} placement="bottom" label="Media jobs" onClose={onClose}>
      <div className="space-y-4 text-sm">
        {blocker && (
          <p className="rounded-md border border-line bg-void/40 px-3 py-2 text-rose">{blocker}</p>
        )}

        <div className="flex flex-wrap gap-1">
          {opTabs.map((t) => (
            <Button
              key={t.id}
              size="sm"
              variant={op === t.id ? "solid" : "ghost"}
              onClick={() => {
                setOp(t.id);
                setError(null);
                setConfirmCancel(false);
              }}
            >
              {t.label}
            </Button>
          ))}
        </div>

        {op === "models" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <input
                type="text"
                className={INPUT_CLASS}
                aria-label="Search media models"
                placeholder="Search name, selector, or kind…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={catalogStatus === "loading" || blocker !== null}
                onClick={() => void loadCatalog()}
              >
                Retry
              </Button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select
                aria-label="Media kind"
                className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="">All kinds</option>
                {HOSTED_MEDIA_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className={INPUT_CLASS}
                aria-label="Category"
                placeholder="Category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              <input
                className={INPUT_CLASS}
                aria-label="Limit"
                type="number"
                min={1}
                max={MAX_MEDIA_JSON_ROWS}
                value={limitText}
                onChange={(e) => setLimitText(e.target.value)}
              />
            </div>
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="Cursor"
              placeholder="Next cursor (optional)"
              value={cursor}
              onChange={(e) => setCursor(e.target.value)}
            />
            {catalogStatus === "loading" && <p className="text-ink-faint">Loading hosted catalog…</p>}
            {catalogStatus === "error" && <p className="text-rose">{catalogError}</p>}
            {catalogStatus === "ready" && (
              <div className="max-h-48 overflow-y-auto rounded-md border border-line-soft divide-y divide-line-soft">
                {models.length === 0 ? (
                  <p className="px-3 py-2 text-ink-faint">No hosted media models reported.</p>
                ) : filteredModels.length === 0 ? (
                  <p className="px-3 py-2 text-ink-faint">No local match for this filter.</p>
                ) : (
                  filteredModels.map((m) => (
                    <button
                      key={m.selector}
                      type="button"
                      onClick={() => {
                        setModel(m.selector);
                        setOp("schema");
                        setError(null);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2"
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-medium text-ink">{m.name}</span>{" "}
                        <span className="font-mono text-xs text-ink-faint">{m.selector}</span>
                      </span>
                      <span className="shrink-0 text-xs text-ink-faint">{m.kind}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {(op === "schema" || op === "run" || op === "submit") && (
          <div className="space-y-1">
            <Label>Model selector</Label>
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="Model selector"
              placeholder="Model selector (stencil/fal/…)"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>
        )}

        {(op === "run" || op === "submit") && (
          <div className="space-y-1">
            <Label>Input JSON object</Label>
            <textarea
              aria-label="Input JSON object"
              rows={5}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              className="w-full rounded-md border border-line bg-surface p-2 font-mono text-xs text-ink"
            />
            <p className="text-xs text-ink-faint">
              Hosted media calls may upload inputs and incur provider charges. Interrupting a wait does not cancel a submitted job.
            </p>
          </div>
        )}

        {(op === "get" || op === "cancel") && (
          <div className="space-y-1">
            <Label>Job ID</Label>
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="Job ID"
              placeholder="Paste job ID…"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
            />
          </div>
        )}

        {op === "get" && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={wait} onChange={(e) => setWait(e.target.checked)} />
            <span>Wait for job completion before returning</span>
          </label>
        )}

        {(op === "run" || op === "get") && (
          <div className="space-y-1">
            <Label>Output path (optional)</Label>
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="Output path"
              placeholder="Relative output path…"
              value={outputPath}
              onChange={(e) => setOutputPath(e.target.value)}
            />
          </div>
        )}

        {op === "cancel" && (
          <label className="flex items-center gap-2 text-rose">
            <input
              type="checkbox"
              checked={confirmCancel}
              onChange={(e) => setConfirmCancel(e.target.checked)}
            />
            <span>Confirm cancelling this remote hosted job</span>
          </label>
        )}

        {error && <p className="text-rose">{error}</p>}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={blocker !== null} onClick={handleAddToDraft}>
            Add to draft
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

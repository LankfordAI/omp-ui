// Renders structured eval media evidence (saved output paths, reported
// provider/model/voice/size/quality, and hosted job summaries) next to the
// tool card's image strip (omp 19.9.0, issues #1989/#1991).

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { EvalMedia } from "../../lib/eval-media";
import { backendFor } from "../../backend";
import { useStore } from "../../store";
import { cn } from "../../lib/cn";

const LazyMeshPreview = lazy(() =>
  import("./MeshPreview").then((m) => ({ default: m.MeshPreview })),
);

function basename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function EvalMediaResults({
  tabId,
  toolCallId,
  instanceId = null,
  media,
}: {
  tabId: string;
  toolCallId: string;
  instanceId?: string | null;
  media: EvalMedia;
}) {
  const [readErrors, setReadErrors] = useState<Record<string, string>>({});
  const [loadedPreviews, setLoadedPreviews] = useState<
    Record<string, { url: string; previewKind: string; mime: string; bytes?: Uint8Array }>
  >({});
  const ownerInstanceId = useStore((s) => s.tabs.find((t) => t.tabId === tabId)?.instanceId ?? null);
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const sessionId = useStore((s) => s.rpc[tabId]?.session?.sessionId ?? null);
  const processKey = useStore((s) => s.rpc[tabId]?.capabilities?.processKey ?? null);
  const setMediaRequestSeed = useStore((s) => s.setMediaRequestSeed);
  const targetInstanceId = instanceId ?? ownerInstanceId;
  const canCollect = !isGuest && processKey !== null;
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const urlsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    mountedRef.current = true;
    const urls = urlsRef.current;
    return () => {
      mountedRef.current = false;
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  const loadFile = async (reportedPath: string) => {
    setLoadingPath(reportedPath);
    try {
      const res = await backendFor(targetInstanceId).readEvalMedia(tabId, toolCallId, reportedPath);
      if (!mountedRef.current) return;
      if (!res.ok) {
        const msg =
          res.reason === "too-large"
            ? `File too large (${res.size} bytes; limit ${res.maxBytes} bytes)`
            : res.reason === "unsupported"
              ? "Unsupported media format"
              : res.reason === "read-error"
                ? res.message
                : "Unavailable on this host";
        setReadErrors((prev) => ({ ...prev, [reportedPath]: msg }));
        return;
      }
      const { data, mime, previewKind } = res.metadata;
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mime });
      const url = URL.createObjectURL(blob);
      if (!mountedRef.current) {
        URL.revokeObjectURL(url);
        return;
      }
      urlsRef.current.add(url);
      setLoadedPreviews((prev) => {
        const old = prev[reportedPath];
        if (old !== undefined) {
          URL.revokeObjectURL(old.url);
          urlsRef.current.delete(old.url);
        }
        return {
          ...prev,
          [reportedPath]: {
            url,
            previewKind,
            mime,
            ...(previewKind === "mesh" ? { bytes } : {}),
          },
        };
      });
    } catch {
      if (mountedRef.current) {
        setReadErrors((prev) => ({ ...prev, [reportedPath]: "Could not read media output" }));
      }
    } finally {
      if (mountedRef.current) setLoadingPath(null);
    }
  };

  const hasMeta =
    media.provider !== undefined ||
    media.model !== undefined ||
    media.voice !== undefined ||
    media.size !== undefined ||
    media.quality !== undefined;

  return (
    <div className="mt-2 space-y-2 rounded-md border border-line-soft bg-surface-inset/50 p-2.5 text-xs">
      {hasMeta && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-mid">
          {media.provider && <span>Provider: {media.provider}</span>}
          {media.model && <span className="font-mono text-ink">{media.model}</span>}
          {media.voice && <span>Voice: {media.voice}</span>}
          {media.size && <span>Size: {media.size}</span>}
          {media.quality && <span>Quality: {media.quality}</span>}
        </div>
      )}

      {media.search && (
        <div className="space-y-1 rounded border border-line-soft bg-surface px-2 py-1.5">
          <div className="text-[11px] font-medium text-ink">
            Models ({media.search.models.length})
          </div>
          {media.search.models.length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto select-text">
              {media.search.models.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-2 text-[11px]">
                  <span className="font-mono text-ink">{row.id}</span>
                  {row.name && <span className="text-ink-mid">{row.name}</span>}
                  {row.kind && <span className="text-ink-faint">{row.kind}</span>}
                  {row.category && <span className="text-ink-faint">{row.category}</span>}
                </li>
              ))}
            </ul>
          )}
          {media.search.nextCursor && (
            <div className="select-text text-[11px] text-ink-faint">
              Next cursor: <span className="font-mono">{media.search.nextCursor}</span>
            </div>
          )}
        </div>
      )}

      {media.schema && (
        <div className="space-y-1 rounded border border-line-soft bg-surface px-2 py-1.5 select-text">
          {media.schema.model && (
            <div className="font-mono text-[11px] text-ink">{media.schema.model}</div>
          )}
          {media.schema.required && media.schema.required.length > 0 && (
            <div className="text-[11px] text-ink-mid">
              Required: <span className="font-mono">{media.schema.required.join(", ")}</span>
            </div>
          )}
          {media.schema.requiredAlternatives && media.schema.requiredAlternatives.length > 0 && (
            <div className="text-[11px] text-ink-mid">
              One of: <span className="font-mono">{media.schema.requiredAlternatives.join(" | ")}</span>
            </div>
          )}
          {media.schema.summary && (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-ink-faint">
              {media.schema.summary}
            </pre>
          )}
        </div>
      )}

      {media.jobs && media.jobs.length > 0 && (
        <ul className="space-y-1.5">
          {media.jobs.map((job) => (
            <li
              key={job.jobId}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-line-soft bg-surface px-2 py-1.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="select-text font-mono text-[11px] text-ink">{job.jobId}</span>
                  <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] text-ink-mid">
                    {job.status ?? "Status not reported"}
                    {job.queuePosition !== undefined ? ` (#${job.queuePosition})` : ""}
                  </span>
                </div>
                {job.model && <div className="truncate font-mono text-[10px] text-ink-faint">{job.model}</div>}
                {job.adjustments && (
                  <div className="text-[11px] text-ink-faint">Adjusted: {job.adjustments}</div>
                )}
                {job.error && <div className="text-[11px] text-rose">{job.error}</div>}
              </div>
              {canCollect && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard?.writeText(job.jobId)}
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-mid hover:text-ink"
                  >
                    Copy ID
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMediaRequestSeed({
                        tabId,
                        sessionId,
                        processKey,
                        jobId: job.jobId,
                      })
                    }
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink hover:bg-surface-hover"
                  >
                    Check / collect
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {media.paths && media.paths.length > 0 && (
        <ul className="space-y-1.5">
          {media.paths.map((reportedPath) => {
            const name = basename(reportedPath);
            const preview = loadedPreviews[reportedPath];
            const err = readErrors[reportedPath];
            return (
              <li
                key={reportedPath}
                className="space-y-1.5 rounded border border-line-soft bg-surface px-2 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-[11px] text-ink" title={name}>
                    {name}
                  </span>
                  {preview === undefined && (
                    <button
                      type="button"
                      disabled={loadingPath === reportedPath}
                      onClick={() => void loadFile(reportedPath)}
                      className={cn(
                        "shrink-0 rounded border border-line px-2 py-0.5 text-[11px] text-ink hover:bg-surface-hover",
                        loadingPath === reportedPath && "opacity-60",
                      )}
                    >
                      {loadingPath === reportedPath ? "Loading…" : "Preview"}
                    </button>
                  )}
                </div>
                {err && <p className="text-[11px] text-ink-faint">{err}</p>}
                {preview && preview.previewKind === "image" && (
                  <img
                    src={preview.url}
                    alt={name}
                    className="max-h-72 max-w-full rounded border border-line-soft object-contain"
                  />
                )}
                {preview && preview.previewKind === "audio" && (
                  <audio controls preload="metadata" src={preview.url} className="w-full" />
                )}
                {preview && preview.previewKind === "video" && (
                  <video
                    controls
                    preload="metadata"
                    src={preview.url}
                    className="max-h-80 w-full rounded border border-line-soft"
                  />
                )}
                {preview && preview.previewKind === "mesh" && preview.bytes && (
                  <Suspense fallback={<p className="text-[11px] text-ink-faint">Loading 3D preview…</p>}>
                    <LazyMeshPreview bytes={preview.bytes} mime={preview.mime} name={name} />
                  </Suspense>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

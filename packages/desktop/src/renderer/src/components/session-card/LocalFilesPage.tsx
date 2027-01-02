import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCAL_URI_PREFIX, isValidLocalRelativeName, localUriForValue } from "@omp-ui/core/local-uri";
import { formatBytes, relativeTime } from "../../lib/format";
import { useStore } from "../../store";
import { Button, Empty } from "../ui";

export interface LocalFileEntry {
  name: string;
  url: string;
  size: number;
  mtimeMs: number;
}

/**
 * Validates that `url` is a single-encoded `local://` URI whose path segments
 * decode once to `name`, rejecting invalid escapes, traversal, empty segments,
 * absolute/drive names, smuggled separators, NUL, backslashes, query, and fragment.
 */
function isMatchingLocalFileUrl(url: string, name: string): boolean {
  if (!url.startsWith(LOCAL_URI_PREFIX)) return false;
  const rawPath = url.slice(LOCAL_URI_PREFIX.length);
  if (
    rawPath.length === 0 ||
    rawPath.includes("\\") ||
    rawPath.includes("\0") ||
    rawPath.includes("?") ||
    rawPath.includes("#")
  ) {
    return false;
  }
  const rawSegments = rawPath.split("/");
  const decodedSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === "") return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (
      decoded === "" ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0") ||
      decoded.includes("?") ||
      decoded.includes("#")
    ) {
      return false;
    }
    decodedSegments.push(decoded);
  }
  return decodedSegments.join("/") === name;
}

/** Parses `get_local_files` RPC response data into validated entries, preserving upstream order. */
export function parseLocalFilesResponse(response: unknown): LocalFileEntry[] | null {
  if (response === null || typeof response !== "object" || !("data" in response)) return null;
  const data = response.data;
  if (data === null || typeof data !== "object" || !("files" in data)) return null;
  const rawFiles = data.files;
  if (!Array.isArray(rawFiles)) return null;

  const parsed: LocalFileEntry[] = [];
  const seen = new Set<string>();
  for (const item of rawFiles) {
    if (
      item === null ||
      typeof item !== "object" ||
      !("name" in item) ||
      !("url" in item) ||
      !("size" in item) ||
      !("mtimeMs" in item)
    ) {
      continue;
    }
    const { name, url, size, mtimeMs } = item;
    if (
      typeof name !== "string" ||
      typeof url !== "string" ||
      typeof size !== "number" ||
      typeof mtimeMs !== "number" ||
      !Number.isFinite(size) ||
      size < 0 ||
      !Number.isFinite(mtimeMs) ||
      !isValidLocalRelativeName(name) ||
      !isMatchingLocalFileUrl(url, name) ||
      seen.has(name)
    ) {
      continue;
    }
    seen.add(name);
    parsed.push({ name, url, size, mtimeMs });
  }
  return parsed;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim() !== "") return err.message;
  if (typeof err === "string" && err.trim() !== "") return err;
  return fallback;
}

/**
 * Lists the session's `local://` artifacts from OMP 19.9.2+ (`get_local_files`),
 * filters locally by filename, and resolves + opens a selected file in the editor pane.
 */
export function LocalFilesPage({
  tabId,
  onOpened,
}: {
  tabId: string;
  onOpened?: () => void;
}) {
  const rpcCommand = useStore((s) => s.rpcCommand);
  const openEditorPane = useStore((s) => s.openEditorPane);
  const sessionId = useStore((s) => s.rpc[tabId]?.session?.sessionId ?? null);

  const [files, setFiles] = useState<LocalFileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [openingName, setOpeningName] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const mountedRef = useRef(true);
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const loadFiles = useCallback(async () => {
    const gen = ++generationRef.current;
    setLoading(true);
    setError(null);
    setOpenError(null);
    setOpeningName(null);
    try {
      const response = await rpcCommand(tabId, { type: "get_local_files" }, { quiet: true });
      if (!mountedRef.current || generationRef.current !== gen) return;
      const parsed = parseLocalFilesResponse(response);
      if (parsed === null) {
        setError("Could not read local files from this session.");
        return;
      }
      setFiles(parsed);
    } catch (err) {
      if (!mountedRef.current || generationRef.current !== gen) return;
      setError(errorMessage(err, "Could not load local files."));
    } finally {
      if (mountedRef.current && generationRef.current === gen) {
        setLoading(false);
      }
    }
  }, [rpcCommand, tabId]);

  useEffect(() => {
    setFiles([]);
    setQuery("");
    void loadFiles();
  }, [tabId, sessionId, loadFiles]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return files;
    return files.filter((file) => file.name.toLowerCase().includes(needle));
  }, [files, query]);

  const handleOpen = useCallback(
    async (file: LocalFileEntry) => {
      if (openingName === file.name) return;
      const gen = generationRef.current;
      setOpeningName(file.name);
      setOpenError(null);
      try {
        await rpcCommand(tabId, { type: "resolve_local_file", target: file.url }, { quiet: true });
        if (!mountedRef.current || generationRef.current !== gen) return;
        openEditorPane(tabId, { path: localUriForValue(file.name) });
        onOpened?.();
      } catch (err) {
        if (!mountedRef.current || generationRef.current !== gen) return;
        setOpenError(errorMessage(err, `Could not open ${file.name}.`));
      } finally {
        if (mountedRef.current && generationRef.current === gen) {
          setOpeningName((current) => (current === file.name ? null : current));
        }
      }
    },
    [openingName, rpcCommand, tabId, openEditorPane, onOpened],
  );

  return (
    <div className="space-y-2 px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter local files…"
          aria-label="Filter local files"
          className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
        />
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadFiles()}>
          Refresh
        </Button>
      </div>

      {openError !== null && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-rose/30 bg-rose/10 px-2.5 py-1.5 text-xs text-rose"
        >
          <span className="min-w-0 flex-1 break-words">{openError}</span>
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadFiles()}>
            Refresh
          </Button>
        </div>
      )}

      {loading && files.length === 0 ? (
        <div className="py-6 text-center text-xs text-ink-dim">Loading local files…</div>
      ) : error !== null ? (
        <div role="alert" className="space-y-2 rounded-md border border-rose/30 bg-rose/10 p-3 text-center">
          <p className="text-xs text-rose">{error}</p>
          <Button size="sm" variant="ghost" onClick={() => void loadFiles()}>
            Retry
          </Button>
        </div>
      ) : files.length === 0 ? (
        <Empty title="No local files" hint="Artifacts and spill logs saved to local:// appear here." />
      ) : filtered.length === 0 ? (
        <Empty title="No matching files" hint={`No local files match “${query.trim()}”.`} />
      ) : (
        <ul className="divide-y divide-line-soft rounded-md border border-line-soft bg-surface">
          {filtered.map((file) => {
            const isOpening = openingName === file.name;
            const modified = relativeTime(new Date(file.mtimeMs).toISOString());
            return (
              <li key={file.name}>
                <button
                  type="button"
                  disabled={isOpening}
                  onClick={() => void handleOpen(file)}
                  title={file.name}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-hover disabled:cursor-wait disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{file.name}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-ink-dim">
                    {formatBytes(file.size)}
                    {modified !== "" ? ` · ${modified}` : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

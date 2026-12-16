import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  isMediaPreviewKind,
  previewKindForPath,
  previewKindLabel,
  type MediaPreviewKind,
  type PreviewKind,
  type SourcePreviewKind,
} from "@omp-ui/core/file-preview";
import { localValueFromUri } from "@omp-ui/core/local-uri";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import { formatBytes, formatMediaDuration } from "../../lib/format";
import type { FileLinkTarget } from "../../lib/file-links";
import { createBlobPreview, revokeBlobUrl } from "../../lib/preview-media";
import { useStore } from "../../store";
import { FileIcon } from "../FileIcon";
import { useTabPainting } from "../TabPaintingContext";
import { ImagePreview } from "./ImagePreview";
import { MarkdownPreview } from "./MarkdownPreview";
import { NativeMediaPreview } from "./NativeMediaPreview";
import { SvgPreview } from "./SvgPreview";

export interface InlineMediaCardProps {
  tabId: string;
  cwd: string | undefined;
  instanceId: string | null;
  target: FileLinkTarget;
}

type InlineCardErrorContent =
  | { errorKind: "too-large"; previewKind: PreviewKind; size: number; maxBytes: number }
  | { errorKind: "cannot-preview" }
  | { errorKind: "unavailable" };

type InlineCardReady =
  | {
      status: "ready";
      previewKind: MediaPreviewKind;
      mime: string;
      animated: boolean;
      blob: Blob;
      url: string;
      size: number;
      mtimeMs: number;
    }
  | {
      status: "ready";
      previewKind: SourcePreviewKind;
      text: string;
      size: number;
      mtimeMs: number;
    };

type InlineCardState =
  | { status: "loading" }
  | { status: "hidden" }
  | InlineCardReady
  | ({ status: "error" } & InlineCardErrorContent);

function cardBaseName(filePath: string): string {
  const value = localValueFromUri(filePath) ?? filePath;
  const normalized = value.replace(/\\/g, "/");
  const cut = normalized.lastIndexOf("/");
  return cut === -1 ? normalized : normalized.slice(cut + 1);
}

/**
 * Variant 2 asset card (#1756/#1757): owns one target load, lazy-loads at
 * `rootMargin: "120px"`, shares all viewer components with EditorPane, and
 * opens the same canonical target in Editor pane A through Open viewer.
 */
export function InlineMediaCard({
  tabId,
  cwd,
  instanceId,
  target,
}: InlineMediaCardProps) {
  const previewKind = previewKindForPath(target.path);
  const base = cardBaseName(target.path);
  const painting = useTabPainting();
  const hasIntersectionObserver = typeof IntersectionObserver !== "undefined";
  const [seen, setSeen] = useState(!hasIntersectionObserver);
  const [intersecting, setIntersecting] = useState(!hasIntersectionObserver);
  const [state, setState] = useState<InlineCardState>({ status: "loading" });
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const [durationSeconds, setDurationSeconds] = useState<number | undefined>(undefined);
  const articleRef = useRef<HTMLElement | null>(null);
  const loadTokenRef = useRef(0);
  const ownedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const element = articleRef.current;
    if (element === null) return;
    const loadObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry?.isIntersecting === true) {
          setSeen(true);
          setIntersecting(true);
          loadObserver.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    const visibilityObserver = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      setIntersecting(entry?.isIntersecting === true);
    });
    loadObserver.observe(element);
    visibilityObserver.observe(element);
    return () => {
      loadObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!seen || previewKind === null) return;
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    let active = true;
    const isCurrent = (): boolean => active && loadTokenRef.current === token;
    setImageDims(null);
    setDurationSeconds(undefined);
    setState({ status: "loading" });

    const setHidden = (): void => {
      if (isCurrent()) setState({ status: "hidden" });
    };
    const setError = (error: InlineCardErrorContent): void => {
      if (!isCurrent()) return;
      if (error.errorKind === "too-large") {
        setState({
          status: "error",
          errorKind: "too-large",
          previewKind: error.previewKind,
          size: error.size,
          maxBytes: error.maxBytes,
        });
      } else {
        setState({ status: "error", errorKind: error.errorKind });
      }
    };
    const acceptMedia = (
      metadata: {
        previewKind: MediaPreviewKind;
        mime: string;
        animated: boolean;
        data: string;
        size: number;
        mtimeMs: number;
      },
    ): boolean => {
      if (metadata.previewKind !== previewKind) {
        setError({ errorKind: "cannot-preview" });
        return false;
      }
      const generated = createBlobPreview(metadata.data, metadata.mime);
      if (!isCurrent()) {
        revokeBlobUrl(generated.url);
        return false;
      }
      if (ownedUrlRef.current !== null) revokeBlobUrl(ownedUrlRef.current);
      ownedUrlRef.current = generated.url;
      setState({
        status: "ready",
        previewKind: metadata.previewKind,
        mime: metadata.mime,
        animated: metadata.animated,
        blob: generated.blob,
        url: generated.url,
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
      });
      return true;
    };

    const load = async (): Promise<void> => {
      try {
        const api = typeof backendFor === "function" ? backendFor(instanceId) ?? null : null;
        if (api === null) {
          setHidden();
          return;
        }
        if (target.scope === "local") {
          if (typeof api.readLocalFile !== "function") {
            setHidden();
            return;
          }
          const localValue = localValueFromUri(target.path);
          if (localValue === null) {
            setHidden();
            return;
          }
          const result = await api.readLocalFile(tabId, localValue);
          if (isMediaPreviewKind(previewKind)) {
            if (!result.ok) {
              if (!isCurrent()) return;
              switch (result.reason) {
                case "outside":
                case "not-found":
                case "legacy":
                  setHidden();
                  return;
                case "too-large":
                  setError({
                    errorKind: "too-large",
                    previewKind:
                      result.previewKind === "text" ? previewKind : result.previewKind,
                    size: result.size,
                    maxBytes: result.maxBytes,
                  });
                  return;
                case "read-error":
                  setError({ errorKind: "unavailable" });
                  return;
                case "unsupported":
                case "not-file":
                  setError({ errorKind: "cannot-preview" });
                  return;
              }
            }
            if (result.kind !== "bytes") {
              setError({ errorKind: "cannot-preview" });
              return;
            }
            acceptMedia(result.metadata);
            return;
          }
          if (!isCurrent()) return;
          if (!result.ok) {
            switch (result.reason) {
              case "outside":
              case "not-found":
              case "legacy":
                setHidden();
                return;
              case "too-large":
                setError({
                  errorKind: "too-large",
                  previewKind: result.previewKind === "text" ? previewKind : result.previewKind,
                  size: result.size,
                  maxBytes: result.maxBytes,
                });
                return;
              case "read-error":
                setError({ errorKind: "unavailable" });
                return;
              case "unsupported":
              case "not-file":
                setError({ errorKind: "cannot-preview" });
                return;
            }
          }
          if (result.kind !== "text") {
            setError({ errorKind: "cannot-preview" });
            return;
          }
          setState({
            status: "ready",
            previewKind,
            text: result.content,
            size: result.size,
            mtimeMs: result.mtimeMs,
          });
          return;
        }

        const root = cwd;
        if (!root) {
          setError({ errorKind: "unavailable" });
          return;
        }
        if (isMediaPreviewKind(previewKind)) {
          if (typeof api.readProjectFileBytes !== "function") {
            setHidden();
            return;
          }
          const result = await api.readProjectFileBytes(root, target.path);
          if (!result.ok) {
            if (!isCurrent()) return;
            switch (result.reason) {
              case "outside":
              case "not-found":
                setHidden();
                return;
              case "forbidden":
                setError({ errorKind: "cannot-preview" });
                return;
              case "too-large":
                setError({
                  errorKind: "too-large",
                  previewKind: result.previewKind,
                  size: result.size,
                  maxBytes: result.maxBytes,
                });
                return;
              case "unsupported":
              case "not-file":
                setError({ errorKind: "cannot-preview" });
                return;
              case "read-error":
                setError({ errorKind: "unavailable" });
                return;
            }
          }
          acceptMedia(result.metadata);
          return;
        }

        if (typeof api.readProjectFile !== "function") {
          setHidden();
          return;
        }
        const result = await api.readProjectFile(root, target.path);
        if (!isCurrent()) return;
        if (!result.ok) {
          switch (result.reason) {
            case "outside":
            case "not-found":
              setHidden();
              return;
            case "binary":
              setError({ errorKind: "cannot-preview" });
              return;
            case "not-file":
              setError({ errorKind: "cannot-preview" });
              return;
            case "too-large":
              setError({
                errorKind: "too-large",
                previewKind,
                size: result.size,
                maxBytes: result.maxBytes,
              });
              return;
            case "read-error":
              setError({ errorKind: "unavailable" });
              return;
          }
        }
        setState({
          status: "ready",
          previewKind,
          text: result.content,
          size: result.size,
          mtimeMs: result.mtimeMs,
        });
      } catch {
        setError({ errorKind: "unavailable" });
      }
    };

    void load();
    return () => {
      active = false;
      loadTokenRef.current += 1;
      if (ownedUrlRef.current !== null) {
        revokeBlobUrl(ownedUrlRef.current);
        ownedUrlRef.current = null;
      }
    };
  }, [seen, previewKind, target.scope, target.path, tabId, cwd, instanceId]);

  if (previewKind === null || state.status === "hidden") return null;

  const kindLabel = previewKindLabel(previewKind);
  let facts = kindLabel;
  if (state.status === "ready") {
    const readyLabel = previewKindLabel(state.previewKind);
    const sizeLabel = formatBytes(state.size);
    if (state.previewKind === "image") {
      facts =
        imageDims !== null
          ? `${readyLabel} · ${imageDims.width}×${imageDims.height} · ${sizeLabel}`
          : `${readyLabel} · ${sizeLabel}`;
    } else if (state.previewKind === "svg" || state.previewKind === "markdown") {
      facts = `${readyLabel} · ${sizeLabel}`;
    } else {
      const formattedDuration = formatMediaDuration(durationSeconds);
      facts = `${readyLabel}${formattedDuration !== "" ? ` · ${formattedDuration}` : ""} · ${sizeLabel}`;
    }
  }

  const bodyClassName = cn(
    "min-w-0 flex-1 overflow-hidden",
    previewKind === "video" ? "h-48" : "h-36",
  );
  let body: ReactNode;
  if (state.status === "loading") {
    body = (
      <div
        className={cn(bodyClassName, "flex items-center justify-center bg-sunken/40 px-4")}
        aria-hidden="true"
      >
        <div className="h-3 w-32 animate-pulse rounded bg-hover" />
      </div>
    );
  } else if (state.status === "error") {
    body = (
      <div
        className={cn(
          bodyClassName,
          "flex items-center justify-center px-4 py-3 text-center text-xs",
        )}
      >
        <div role="alert" className="flex flex-col items-center gap-1">
          {state.errorKind === "too-large" ? (
            <>
              <strong className="font-medium text-ink-mid">Too large to preview</strong>
              <p className="text-ink-faint">
                {formatBytes(state.size)} exceeds the {formatBytes(state.maxBytes)}{" "}
                {previewKindLabel(state.previewKind)} preview limit.
              </p>
            </>
          ) : (
            <strong className="font-medium text-ink-mid">
              {state.errorKind === "unavailable"
                ? "Preview unavailable."
                : "This file cannot be previewed."}
            </strong>
          )}
        </div>
      </div>
    );
  } else {
    switch (state.previewKind) {
      case "image":
        body = (
          <div className={cn(bodyClassName, "relative")}>
            <ImagePreview
              key={state.url}
              url={state.url}
              blob={state.blob}
              mime={state.mime}
              animated={state.animated}
              alt={`${base} preview`}
              fit="fit"
              onDimensions={(dims) => setImageDims(dims)}
            />
          </div>
        );
        break;
      case "svg":
        body = (
          <div
            className={cn(
              bodyClassName,
              "relative flex items-center justify-center p-3",
            )}
          >
            <div className="preview-media-center h-full w-full min-h-0">
              <SvgPreview text={state.text} />
            </div>
          </div>
        );
        break;
      case "markdown":
        body = (
          <div className={cn(bodyClassName, "inline-media-fade relative")}>
            <MarkdownPreview compact text={state.text} className="px-3 py-2" />
          </div>
        );
        break;
      case "video":
        body = (
          <div className={cn(bodyClassName, "relative")}>
            <NativeMediaPreview
              key={state.url}
              kind="video"
              url={state.url}
              mime={state.mime}
              active={intersecting && painting}
              onDuration={(seconds) => setDurationSeconds(seconds)}
            />
          </div>
        );
        break;
      case "audio":
        body = (
          <div
            className={cn(
              bodyClassName,
              "relative flex items-center justify-center p-3",
            )}
          >
            <NativeMediaPreview
              key={state.url}
              kind="audio"
              url={state.url}
              mime={state.mime}
              active={intersecting && painting}
              onDuration={(seconds) => setDurationSeconds(seconds)}
            />
          </div>
        );
        break;
    }
  }

  const openViewer = (): void => {
    useStore.getState().openEditorPane(tabId, {
      path: target.path,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    });
  };

  return (
    <article
      ref={(element) => {
        articleRef.current = element;
      }}
      role="listitem"
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border border-line bg-surface",
        previewKind === "video" && "col-span-full",
      )}
      data-inline-media-card={previewKind}
      data-inline-media-scope={target.scope}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-1.5 border-b border-line-soft bg-sunken/70 px-2.5 py-1 text-xs">
        <FileIcon path={target.path} />
        <span
          className="min-w-0 truncate font-mono font-medium text-ink"
          title={target.path}
        >
          {base}
        </span>
        <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-ink-dim">
          {kindLabel}
        </span>
        <span
          data-inline-media-facts
          className="min-w-0 truncate font-mono text-[10px] text-ink-faint"
        >
          {facts}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className="shrink-0 font-mono text-[11px] text-iris hover:text-ink"
          aria-label={`Open viewer for ${base}`}
          onClick={openViewer}
        >
          Open viewer ↗
        </button>
      </div>
      {body}
    </article>
  );
}

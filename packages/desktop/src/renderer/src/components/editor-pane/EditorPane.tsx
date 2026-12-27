import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  isMediaPreviewKind,
  isSourcePreviewKind,
  previewKindForPath,
  previewKindLabel,
  type MediaPreviewKind,
  type SourcePreviewKind,
} from "@omp-ui/core/file-preview";
import {
  isLocalUri,
  localValueFromUri,
} from "@omp-ui/core/local-uri";
import type {
  LocalFileReadResult,
  MediaBytesPayload,
  ProjectFileBytesResult,
  ProjectFileReadResult,
} from "@omp-ui/core/types";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import { splitDisplayPath } from "../../lib/exchange-changes";
import { collectSessionFiles, formatLineRangeSuffix, type FileScope } from "../../lib/file-links";
import { formatBytes, formatMediaDuration } from "../../lib/format";
import { IS_ELECTRON } from "../../lib/platform";
import { createBlobPreview, revokeBlobUrl } from "../../lib/preview-media";
import { projectKey } from "../../lib/project-key";
import { findOwner, sessionCwd, useStore } from "../../store";
import { FileIcon } from "../FileIcon";
import { HtmlPreview } from "../media/HtmlPreview";
import { ImagePreview } from "../media/ImagePreview";
import { MarkdownPreview } from "../media/MarkdownPreview";
import { NativeMediaPreview } from "../media/NativeMediaPreview";
import { SvgPreview } from "../media/SvgPreview";
import { useTabPainting } from "../TabPaintingContext";
import {
  Button,
  CopyButton,
  Empty,
  ICON_STROKE,
  IconButton,
  IconClose,
  IconPencil,
  IconRefresh,
} from "../ui";
import { CodeEditorSurface, type EditorCursorPos } from "./CodeEditorSurface";

export type EditorPanePosture = "split" | "column" | "sheet";

const NO_ITEMS: never[] = [];

type EditorErrorReason =
  | "outside"
  | "not-found"
  | "not-file"
  | "binary"
  | "too-large"
  | "unsupported"
  | "forbidden"
  | "legacy"
  | "read-error";

type FileBufferState =
  | { status: "loading" }
  | {
      status: "ready";
      kind: "text";
      scope: FileScope;
      displayPath: string;
      absPath?: string;
      outsideProject: boolean;
      editingUnlocked: boolean;
      sourcePreview: SourcePreviewKind | null;
      savedContent: string;
      content: string;
      mtimeMs: number;
      size: number;
      resetNonce: number;
      reloading?: boolean;
      saving: boolean;
      savedFlash: boolean;
      externalChanged: boolean;
      error: string | null;
    }
  | {
      status: "ready";
      kind: "media";
      scope: FileScope;
      displayPath: string;
      absPath?: string;
      outsideProject: boolean;
      previewKind: MediaPreviewKind;
      mime: string;
      animated: boolean;
      blob: Blob;
      blobUrl: string;
      mtimeMs: number;
      size: number;
      resetNonce: number;
      reloading?: boolean;
      error: string | null;
    }
  | {
      status: "error";
      reason?: EditorErrorReason;
      message: string;
      detail?: string;
    };

interface EditorErrorCopy {
  reason: EditorErrorReason;
  message: string;
  detail?: string;
}

function cannotPreviewCopy(reason: EditorErrorReason): EditorErrorCopy {
  return {
    reason,
    message: "This file cannot be previewed.",
    detail: "Binary files have no text source and no built-in viewer for this format.",
  };
}

function textTooLargeCopy(size: number, maxBytes: number): EditorErrorCopy {
  return {
    reason: "too-large",
    message: "File is too large for the built-in editor.",
    detail: `${formatBytes(size)} exceeds the ${formatBytes(maxBytes)} limit.`,
  };
}

function mediaTooLargeCopy(
  size: number,
  maxBytes: number,
  previewKind: MediaPreviewKind,
): EditorErrorCopy {
  return {
    reason: "too-large",
    message: "Too large to preview.",
    detail: `${formatBytes(size)} exceeds the ${formatBytes(maxBytes)} ${previewKindLabel(previewKind)} preview limit.`,
  };
}

function projectMissingCopy(reason: "outside" | "not-found" | "not-file"): EditorErrorCopy {
  if (reason === "not-found") {
    return {
      reason,
      message: "File not found on disk.",
      detail: "It may have been moved, renamed, or deleted.",
    };
  }
  if (reason === "outside") {
    return {
      reason,
      message: "Outside project root.",
      detail: "The built-in editor only opens files inside this session's project or repository.",
    };
  }
  return { reason, message: "Path is not a regular file." };
}

function forbiddenCopy(): EditorErrorCopy {
  return {
    reason: "forbidden",
    message: "Protected path cannot be previewed.",
    detail:
      "Files under .git and protected omp/omp-ui data folders are read-only and cannot be read by the previewer.",
  };
}

function formatProjectTextError(
  result: Extract<ProjectFileReadResult, { ok: false }>,
): EditorErrorCopy {
  switch (result.reason) {
    case "outside":
    case "not-found":
    case "not-file":
      return projectMissingCopy(result.reason);
    case "binary":
      return cannotPreviewCopy("binary");
    case "too-large":
      return textTooLargeCopy(result.size, result.maxBytes);
    case "read-error":
      return { reason: "read-error", message: "Could not read file.", detail: result.message };
  }
}

function formatProjectBytesError(
  result: Extract<ProjectFileBytesResult, { ok: false }>,
): EditorErrorCopy {
  switch (result.reason) {
    case "outside":
    case "not-found":
    case "not-file":
      return projectMissingCopy(result.reason);
    case "forbidden":
      return forbiddenCopy();
    case "too-large":
      return mediaTooLargeCopy(result.size, result.maxBytes, result.previewKind);
    case "unsupported":
      return cannotPreviewCopy("unsupported");
    case "read-error":
      return { reason: "read-error", message: "Could not read file.", detail: result.message };
  }
}

function formatLocalError(result: Extract<LocalFileReadResult, { ok: false }>): EditorErrorCopy {
  switch (result.reason) {
    case "outside":
      return {
        reason: "outside",
        message: "File is outside this session's local folder.",
        detail: "The built-in editor only reads files inside this session's local folder.",
      };
    case "not-found":
      return {
        reason: "not-found",
        message: "File not found in this session's local folder.",
        detail: "It may have been removed, renamed, or never written.",
      };
    case "not-file":
      return { reason: "not-file", message: "Path is not a regular file." };
    case "legacy":
      return {
        reason: "legacy",
        message: "Local session files are unavailable.",
        detail: "This session's harness predates local:// file storage.",
      };
    case "too-large": {
      const kind = result.previewKind;
      if (kind === "image" || kind === "video" || kind === "audio") {
        return mediaTooLargeCopy(result.size, result.maxBytes, kind);
      }
      return textTooLargeCopy(result.size, result.maxBytes);
    }
    case "unsupported":
      return cannotPreviewCopy("unsupported");
    case "read-error":
      return { reason: "read-error", message: "Could not read file.", detail: result.message };
  }
}

function revokeBufferMediaUrl(buffer: FileBufferState | undefined): void {
  if (buffer?.status === "ready" && buffer.kind === "media") {
    revokeBlobUrl(buffer.blobUrl);
  }
}

function splitEditorPath(
  filePath: string,
  cwd: string | undefined,
  outsideProject: boolean,
): { base: string; dir: string; full: string } {
  const localValue = localValueFromUri(filePath);
  if (localValue !== null) {
    const cut = localValue.lastIndexOf("/");
    if (cut === -1) {
      return { base: localValue, dir: "local://", full: `local://${localValue}` };
    }
    const dirValue = localValue.slice(0, cut);
    return {
      base: localValue.slice(cut + 1),
      dir: `local://${dirValue}/`,
      full: `local://${localValue}`,
    };
  }
  if (!outsideProject) return splitDisplayPath(filePath, cwd);
  const normalized = filePath.replace(/\\/g, "/");
  const cut = normalized.lastIndexOf("/");
  if (cut === -1) return { base: normalized, dir: "", full: normalized };
  if (cut === 0) return { base: normalized.slice(1), dir: "/", full: normalized };
  const dir = normalized.slice(0, cut);
  const formattedDir = /^[a-zA-Z]:$/.test(dir) ? `${dir}/` : dir;
  return {
    base: normalized.slice(cut + 1),
    dir: formattedDir,
    full: normalized,
  };
}

function IconFullscreen({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      {active ? (
        <path d="M6.2 3v3.2H3M9.8 3v3.2H13M6.2 13V9.8H3M9.8 13V9.8H13" />
      ) : (
        <path d="M3 6.2V3h3.2M13 6.2V3H9.8M3 9.8V13h3.2M13 9.8V13H9.8" />
      )}
    </svg>
  );
}

function IconWrap() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h11M2.5 8h8.5a2 2 0 0 1 0 4H8.5" />
      <path d="M10.2 10.3L8.5 12l1.7 1.7M2.5 12h3.5" />
    </svg>
  );
}

function IconSave() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M3.2 2.5h7.6l2.7 2.7v8.3a.8.8 0 0 1-.8.8H3.2a.8.8 0 0 1-.8-.8V3.3a.8.8 0 0 1 .8-.8z" />
      <path d="M5.2 2.5v3.4h4.8V2.5M5 14.3V9.6h6v4.7" />
    </svg>
  );
}

function IconDiffJump() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M4 2.2h5.2l3.3 3.3v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" />
      <path d="M9.2 2.2v3.3h3.3" />
      <path d="M6.2 8.2h3.6M8 6.4v3.6M6.2 12h3.6" />
    </svg>
  );
}

/**
 * Built-in split Editor pane (#1437, #1756, #1757):
 * - Multi-file open tab strip with FileIcon, dirty dot, and close button
 * - Text files edit in CodeMirror; SVG/Markdown default to inert preview with a Preview/Source toggle
 * - Images/video/audio open read-only viewers over the same confined bytes channel as transcript cards
 * - Local session files are read-only canonical `local://` keys with local:// Copy path
 * - Mod+S save with optimistic mtime conflict protection and auto-reload for clean buffers
 */
export function EditorPane({ tabId, posture }: { tabId: string; posture: EditorPanePosture }) {
  const editorPane = useStore((s) => s.rpc[tabId]?.editorPane);
  const items = useStore((s) => s.rpc[tabId]?.items ?? NO_ITEMS);
  const closeEditorPane = useStore((s) => s.closeEditorPane);
  const setEditorPaneFullscreen = useStore((s) => s.setEditorPaneFullscreen);
  const selectEditorFile = useStore((s) => s.selectEditorFile);
  const closeEditorFile = useStore((s) => s.closeEditorFile);
  const renameEditorFileKey = useStore((s) => s.renameEditorFileKey);
  const openEditorPane = useStore((s) => s.openEditorPane);
  const openDiffPane = useStore((s) => s.openDiffPane);
  const openSettings = useStore((s) => s.openSettings);
  const wrap = useStore((s) => s.editorViewWrap);
  const setWrap = useStore((s) => s.setEditorViewWrap);

  const { cwd, instanceId, chat } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      const rec = owner?.record;
      return {
        cwd: sessionCwd(rec),
        instanceId: owner?.instanceId ?? null,
        chat: rec?.chat === true,
      };
    }),
  );
  const projKey = cwd === undefined ? undefined : projectKey(instanceId, cwd);
  const branchDiffRevision = useStore((s) => (projKey ? (s.branchDiffRevision[projKey] ?? 0) : 0));
  const painting = useTabPainting();

  const openFiles = editorPane?.openFiles ?? [];
  const activePath = editorPane?.activePath ?? null;
  const fullscreen = editorPane?.fullscreen === true;
  const jumpNonce = editorPane?.jumpNonce ?? 0;

  const activeEntry = useMemo(
    () => openFiles.find((f) => f.path === activePath) ?? null,
    [openFiles, activePath],
  );

  // Per-file buffer state keyed by canonical path.
  const [buffers, setBuffers] = useState<Record<string, FileBufferState>>({});
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;
  const [previewModes, setPreviewModes] = useState<Record<string, "preview" | "source">>({});
  const [imageFit, setImageFit] = useState<"fit" | "actual">("fit");
  const [imageDims, setImageDims] = useState<{
    path: string;
    width: number;
    height: number;
  } | null>(null);
  const [mediaDuration, setMediaDuration] = useState<{
    path: string;
    seconds: number;
  } | null>(null);

  const [cursor, setCursor] = useState<EditorCursorPos>({ line: 1, col: 1 });
  const loadTokenRef = useRef<Record<string, number>>({});
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const openSet = new Set(openFiles.map((f) => f.path));
    let dropped = false;
    for (const [key, buffer] of Object.entries(buffersRef.current)) {
      if (openSet.has(key)) continue;
      dropped = true;
      loadTokenRef.current[key] = (loadTokenRef.current[key] ?? 0) + 1;
      revokeBufferMediaUrl(buffer);
    }
    if (!dropped) return;
    setBuffers((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => openSet.has(k))) return prev;
      const next: Record<string, FileBufferState> = {};
      for (const k of keys) {
        if (openSet.has(k)) next[k] = prev[k]!;
      }
      return next;
    });
  }, [openFiles]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      for (const key of Object.keys(loadTokenRef.current)) {
        loadTokenRef.current[key] = (loadTokenRef.current[key] ?? 0) + 1;
      }
      for (const buffer of Object.values(buffersRef.current)) {
        revokeBufferMediaUrl(buffer);
      }
    };
  }, []);

  useEffect(() => {
    setImageFit("fit");
    setImageDims(null);
    setMediaDuration(null);
  }, [activePath]);

  const loadFile = useCallback(
    async (filePath: string, opts?: { forceReload?: boolean; silent?: boolean }) => {
      const localValue = isLocalUri(filePath) ? localValueFromUri(filePath) : null;
      const scope: FileScope = localValue !== null ? "local" : "project";
      const isGuestSession = useStore.getState().state?.guestSession != null;
      if (scope === "project" && !isGuestSession && !cwd) {
        setBuffers((prev) => ({
          ...prev,
          [filePath]: { status: "error", message: "No working directory for this session." },
        }));
        return;
      }

      const token = (loadTokenRef.current[filePath] ?? 0) + 1;
      loadTokenRef.current[filePath] = token;

      if (!opts?.silent) {
        setBuffers((prev) => {
          const existing = prev[filePath];
          if (existing?.status === "ready") {
            if (!opts?.forceReload) return prev;
            return { ...prev, [filePath]: { ...existing, reloading: true } };
          }
          return { ...prev, [filePath]: { status: "loading" } };
        });
      }

      const storeError = (formatted: EditorErrorCopy): void => {
        setBuffers((prev) => {
          const existing = prev[filePath];
          if (existing?.status === "ready") {
            return {
              ...prev,
              [filePath]: { ...existing, reloading: false, error: formatted.message },
            };
          }
          return {
            ...prev,
            [filePath]: {
              status: "error",
              reason: formatted.reason,
              message: formatted.message,
              detail: formatted.detail,
            },
          };
        });
      };

      const commitMedia = (
        canonicalKey: string,
        mediaScope: FileScope,
        displayPath: string,
        absPath: string | undefined,
        outsideProject: boolean,
        metadata: MediaBytesPayload,
        blob: Blob,
        blobUrl: string,
      ): void => {
        if (canonicalKey !== filePath) {
          renameEditorFileKey(tabId, filePath, canonicalKey);
        }
        setBuffers((prev) => {
          const next: Record<string, FileBufferState> = { ...prev };
          if (canonicalKey !== filePath) {
            revokeBufferMediaUrl(next[filePath]);
            delete next[filePath];
          }
          revokeBufferMediaUrl(next[canonicalKey]);
          const existing = next[canonicalKey];
          const prevReset = existing?.status === "ready" ? existing.resetNonce : 0;
          next[canonicalKey] = {
            status: "ready",
            kind: "media",
            scope: mediaScope,
            displayPath,
            ...(absPath !== undefined ? { absPath } : {}),
            outsideProject,
            previewKind: metadata.previewKind,
            mime: metadata.mime,
            animated: metadata.animated,
            blob,
            blobUrl,
            mtimeMs: metadata.mtimeMs,
            size: metadata.size,
            resetNonce: prevReset + 1,
            reloading: false,
            error: null,
          };
          return next;
        });
      };

      try {
        if (scope === "local") {
          const result = await backendFor(instanceId).readLocalFile(tabId, localValue!);
          if (result.ok && result.kind === "bytes") {
            const generated = createBlobPreview(result.metadata.data, result.metadata.mime);
            if (loadTokenRef.current[filePath] !== token) {
              revokeBlobUrl(generated.url);
              return;
            }
            const canonicalKey = result.path || filePath;
            commitMedia(
              canonicalKey,
              "local",
              result.path || filePath,
              undefined,
              false,
              result.metadata,
              generated.blob,
              generated.url,
            );
            return;
          }
          if (loadTokenRef.current[filePath] !== token) return;
          if (!result.ok) {
            storeError(formatLocalError(result));
            return;
          }
          const canonicalKey = result.path || filePath;
          const kind = previewKindForPath(canonicalKey);
          const sourcePreview = isSourcePreviewKind(kind) ? kind : null;
          if (canonicalKey !== filePath) renameEditorFileKey(tabId, filePath, canonicalKey);
          setBuffers((prev) => {
            const next: Record<string, FileBufferState> = { ...prev };
            if (canonicalKey !== filePath) {
              revokeBufferMediaUrl(next[filePath]);
              delete next[filePath];
            }
            revokeBufferMediaUrl(next[canonicalKey]);
            const existing = next[canonicalKey];
            const prevReset = existing?.status === "ready" ? existing.resetNonce : 0;
            next[canonicalKey] = {
              status: "ready",
              kind: "text",
              scope: "local",
              displayPath: result.path,
              outsideProject: false,
              editingUnlocked: false,
              sourcePreview,
              savedContent: result.content,
              content: result.content,
              mtimeMs: result.mtimeMs,
              size: result.size,
              resetNonce: prevReset + 1,
              reloading: false,
              saving: false,
              savedFlash: false,
              externalChanged: false,
              error: null,
            };
            return next;
          });
          return;
        }

        const guest = useStore.getState().state?.guestSession != null;
        if (!guest && !cwd) return;
        const requestedKind = previewKindForPath(filePath);
        if (isMediaPreviewKind(requestedKind)) {
          const result = guest
            ? await backendFor(null).nativeShareReadFileBytes(tabId, filePath)
            : await backendFor(instanceId).readProjectFileBytes(cwd!, filePath);
          if (result.ok) {
            const generated = createBlobPreview(result.metadata.data, result.metadata.mime);
            if (loadTokenRef.current[filePath] !== token) {
              revokeBlobUrl(generated.url);
              return;
            }
            const canonicalKey = result.path || filePath;
            commitMedia(
              canonicalKey,
              "project",
              result.path || filePath,
              result.absPath,
              result.outsideProject === true,
              result.metadata,
              generated.blob,
              generated.url,
            );
            return;
          }
          if (loadTokenRef.current[filePath] !== token) return;
          storeError(formatProjectBytesError(result));
          return;
        }

        const result = guest
          ? await backendFor(null).nativeShareReadFile(tabId, filePath)
          : await backendFor(instanceId).readProjectFile(cwd!, filePath);
        if (loadTokenRef.current[filePath] !== token) return;
        if (!result.ok) {
          storeError(formatProjectTextError(result));
          return;
        }

        const outsideProject = result.outsideProject === true;
        const canonicalKey = result.path || filePath;
        const resultKind = previewKindForPath(canonicalKey);
        const sourcePreview = isSourcePreviewKind(resultKind) ? resultKind : null;
        if (canonicalKey !== filePath) {
          renameEditorFileKey(tabId, filePath, canonicalKey);
        }

        setBuffers((prev) => {
          const canonicalExisting =
            canonicalKey !== filePath ? prev[canonicalKey] : undefined;
          if (
            canonicalExisting?.status === "ready" &&
            canonicalExisting.kind === "text" &&
            !opts?.forceReload
          ) {
            const next: Record<string, FileBufferState> = { ...prev };
            if (canonicalKey !== filePath) {
              revokeBufferMediaUrl(next[filePath]);
              delete next[filePath];
            }
            const dirty = canonicalExisting.content !== canonicalExisting.savedContent;
            const unchanged =
              Math.abs(canonicalExisting.mtimeMs - result.mtimeMs) <= 1 &&
              canonicalExisting.savedContent === result.content;
            if (unchanged) {
              next[canonicalKey] = {
                ...canonicalExisting,
                sourcePreview,
                reloading: false,
              };
            } else if (dirty) {
              next[canonicalKey] = {
                ...canonicalExisting,
                sourcePreview,
                reloading: false,
                externalChanged: true,
              };
            } else {
              next[canonicalKey] = {
                ...canonicalExisting,
                scope: "project",
                displayPath: result.path,
                absPath: result.absPath,
                outsideProject,
                sourcePreview,
                savedContent: result.content,
                content: result.content,
                mtimeMs: result.mtimeMs,
                size: result.size,
                resetNonce: canonicalExisting.resetNonce + 1,
                reloading: false,
                externalChanged: false,
                error: null,
              };
            }
            return next;
          }

          const existing = prev[canonicalKey] ?? prev[filePath];
          const prevReset = existing?.status === "ready" ? existing.resetNonce : 0;
          const dirty =
            existing?.status === "ready" &&
            existing.kind === "text" &&
            existing.content !== existing.savedContent;

          // On silent background check (e.g. after agent edit), never overwrite dirty user edits.
          if (opts?.silent && existing?.status === "ready" && existing.kind === "text") {
            if (
              Math.abs(existing.mtimeMs - result.mtimeMs) <= 1 &&
              existing.savedContent === result.content
            ) {
              return prev;
            }
            if (dirty) {
              return {
                ...prev,
                [canonicalKey]: { ...existing, externalChanged: true },
              };
            }
          }

          const editingUnlocked = !outsideProject
            ? true
            : existing?.status === "ready" &&
                existing.kind === "text" &&
                existing.outsideProject
              ? existing.editingUnlocked
              : false;

          const next: Record<string, FileBufferState> = { ...prev };
          if (canonicalKey !== filePath) {
            revokeBufferMediaUrl(next[filePath]);
            delete next[filePath];
          }
          revokeBufferMediaUrl(next[canonicalKey]);
          next[canonicalKey] = {
            status: "ready",
            kind: "text",
            scope: "project",
            displayPath: result.path,
            absPath: result.absPath,
            outsideProject,
            editingUnlocked,
            sourcePreview,
            savedContent: result.content,
            content: result.content,
            mtimeMs: result.mtimeMs,
            size: result.size,
            resetNonce: prevReset + 1,
            reloading: false,
            saving: false,
            savedFlash: false,
            externalChanged: false,
            error: null,
          };
          return next;
        });
      } catch (err) {
        if (loadTokenRef.current[filePath] !== token) return;
        const detail = err instanceof Error ? err.message : String(err);
        setBuffers((prev) => {
          const existing = prev[filePath];
          if (existing?.status === "ready") {
            return {
              ...prev,
              [filePath]: {
                ...existing,
                reloading: false,
                error: detail || "Could not read file.",
              },
            };
          }
          return {
            ...prev,
            [filePath]: {
              status: "error",
              message: "Could not read file.",
              detail,
            },
          };
        });
      }
    },
    [cwd, instanceId, renameEditorFileKey, tabId],
  );

  // Load the active file if not yet cached.
  useEffect(() => {
    if (!activePath) return;
    if (buffersRef.current[activePath] !== undefined) return;
    void loadFile(activePath);
  }, [activePath, loadFile]);

  // Re-check active file silently whenever the agent modifies project files.
  const prevRevisionRef = useRef(branchDiffRevision);
  useEffect(() => {
    if (branchDiffRevision === prevRevisionRef.current) return;
    prevRevisionRef.current = branchDiffRevision;
    if (!activePath) return;
    const buf = buffersRef.current[activePath];
    if (buf?.status === "ready") {
      void loadFile(activePath, { silent: true });
    }
  }, [branchDiffRevision, activePath, loadFile]);

  const activeBuffer = activePath ? buffers[activePath] : undefined;
  const activeReady = activeBuffer?.status === "ready" ? activeBuffer : null;
  const activeText = activeReady?.kind === "text" ? activeReady : null;
  const activeMedia = activeReady?.kind === "media" ? activeReady : null;
  const previewToggleVisible = activeText !== null && activeText.sourcePreview !== null;
  const defaultPreviewMode: "preview" | "source" =
    activeText?.sourcePreview === "html" && activeText.scope !== "local"
      ? "source"
      : "preview";
  const activePreviewMode =
    previewToggleVisible && activePath !== null
      ? (previewModes[activePath] ?? defaultPreviewMode)
      : null;
  const showingViewer =
    activeMedia !== null ||
    (activeText !== null &&
      activeText.sourcePreview !== null &&
      activePreviewMode === "preview");
  const showingTextSource = activeText !== null && !showingViewer;
  const activeIsLocal = activePath !== null && isLocalUri(activePath);
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const [guestFiles, setGuestFiles] = useState<{
    status: "idle" | "loading" | "ready" | "error";
    list: string[];
  }>({ status: "idle", list: [] });
  const [guestFileFilter, setGuestFileFilter] = useState("");
  useEffect(() => {
    if (!isGuest || openFiles.length > 0) return;
    let cancelled = false;
    setGuestFiles((prev) => (prev.status === "ready" ? prev : { status: "loading", list: prev.list }));
    void backendFor(null)
      .nativeShareListFiles(tabId)
      .then((list) => {
        if (!cancelled) setGuestFiles({ status: "ready", list });
      })
      .catch(() => {
        if (!cancelled) setGuestFiles({ status: "error", list: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [isGuest, openFiles.length, tabId]);
  const filteredGuestFiles = useMemo(() => {
    if (!isGuest) return [];
    const q = guestFileFilter.trim().toLowerCase();
    const source = guestFiles.list;
    if (!q) return source.slice(0, 100);
    const out: string[] = [];
    for (const p of source) {
      if (p.toLowerCase().includes(q)) {
        out.push(p);
        if (out.length >= 100) break;
      }
    }
    return out;
  }, [isGuest, guestFiles.list, guestFileFilter]);
  const isLocalFile = activeReady?.scope === "local";
  const isOutsideProject = activeReady?.outsideProject === true;
  const isTextReadOnly =
    activeText !== null &&
    (isGuest || activeText.scope === "local" || (activeText.outsideProject && !activeText.editingUnlocked));
  const activeDirty =
    activeText !== null && activeText.content !== activeText.savedContent;

  const handleChange = useCallback(
    (nextContent: string) => {
      if (!activePath || showingViewer) return;
      setBuffers((prev) => {
        const cur = prev[activePath];
        if (!cur || cur.status !== "ready" || cur.kind !== "text") return prev;
        if (cur.scope === "local" || (cur.outsideProject && !cur.editingUnlocked)) return prev;
        if (cur.content === nextContent) return prev;
        return {
          ...prev,
          [activePath]: { ...cur, content: nextContent, savedFlash: false, error: null },
        };
      });
    },
    [activePath, showingViewer],
  );

  const handleSave = useCallback(
    async (forceOverwrite = false) => {
      if (isGuest || !cwd || !activePath || !showingTextSource) return;
      const cur = buffersRef.current[activePath];
      if (!cur || cur.status !== "ready" || cur.kind !== "text") return;
      if (cur.scope === "local" || cur.saving) return;
      if (cur.outsideProject && !cur.editingUnlocked) return;
      if (!forceOverwrite && cur.content === cur.savedContent && !cur.externalChanged) return;

      const contentToWrite = cur.content;
      const expectedMtime = forceOverwrite ? null : cur.mtimeMs;
      const unlockedOutsideAbsPath = cur.outsideProject ? cur.absPath ?? null : null;

      setBuffers((prev) => {
        const latest = prev[activePath];
        if (!latest || latest.status !== "ready" || latest.kind !== "text") return prev;
        return { ...prev, [activePath]: { ...latest, saving: true, error: null } };
      });

      try {
        const res = await backendFor(instanceId).writeProjectFile(
          cwd,
          activePath,
          contentToWrite,
          expectedMtime,
          unlockedOutsideAbsPath,
        );
        if (!res.ok) {
          setBuffers((prev) => {
            const latest = prev[activePath];
            if (!latest || latest.status !== "ready" || latest.kind !== "text") return prev;
            if (res.reason === "conflict") {
              return {
                ...prev,
                [activePath]: {
                  ...latest,
                  saving: false,
                  externalChanged: true,
                  error: null,
                },
              };
            }
            const msg =
              res.reason === "forbidden"
                ? "Protected path cannot be edited here (.git and omp/omp-ui data folders are read-only)."
                : res.reason === "outside"
                  ? IS_ELECTRON && instanceId === null
                    ? "Outside-project editing is disabled in Settings → Tools & Safety."
                    : "Cannot write outside the project root."
                  : res.reason === "too-large"
                    ? `File exceeds the ${formatBytes(res.maxBytes)} write limit.`
                    : res.reason === "not-found"
                      ? "File no longer exists on disk."
                      : res.reason === "write-error"
                        ? res.message
                        : "Could not save file.";
            return { ...prev, [activePath]: { ...latest, saving: false, error: msg } };
          });
          return;
        }

        setBuffers((prev) => {
          const latest = prev[activePath];
          if (!latest || latest.status !== "ready" || latest.kind !== "text") return prev;
          return {
            ...prev,
            [activePath]: {
              ...latest,
              saving: false,
              savedContent: contentToWrite,
              mtimeMs: res.mtimeMs,
              size: res.size,
              savedFlash: true,
              externalChanged: false,
              error: null,
            },
          };
        });
        if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => {
          setBuffers((prev) => {
            const latest = prev[activePath];
            if (!latest || latest.status !== "ready" || latest.kind !== "text" || !latest.savedFlash) {
              return prev;
            }
            return { ...prev, [activePath]: { ...latest, savedFlash: false } };
          });
        }, 1600);
      } catch (err) {
        setBuffers((prev) => {
          const latest = prev[activePath];
          if (!latest || latest.status !== "ready" || latest.kind !== "text") return prev;
          return {
            ...prev,
            [activePath]: {
              ...latest,
              saving: false,
              error: err instanceof Error ? err.message : String(err),
            },
          };
        });
      }
    },
    [cwd, activePath, instanceId, showingTextSource],
  );

  // Session-touched files for the helpful empty state when no file is open yet.
  const sessionFiles = useMemo(() => collectSessionFiles(items, cwd).files, [items, cwd]);

  const activeDisplay = activeReady
    ? splitEditorPath(
        activeReady.outsideProject && activeReady.absPath
          ? activeReady.absPath
          : activeReady.displayPath,
        cwd,
        activeReady.outsideProject,
      )
    : activePath
      ? splitEditorPath(activePath, cwd, false)
      : null;

  const selectionLabel = formatLineRangeSuffix(
    activeEntry?.selection?.line,
    activeEntry?.selection?.endLine,
  );

  let subheaderFacts: string | null = null;
  if (activeMedia !== null) {
    const label = previewKindLabel(activeMedia.previewKind);
    if (activeMedia.previewKind === "image") {
      const dims = imageDims?.path === activePath ? imageDims : null;
      subheaderFacts =
        dims !== null
          ? `${label} · ${dims.width}×${dims.height} · ${formatBytes(activeMedia.size)}`
          : `${label} · ${formatBytes(activeMedia.size)}`;
    } else {
      const duration =
        mediaDuration?.path === activePath
          ? formatMediaDuration(mediaDuration.seconds)
          : "";
      subheaderFacts =
        duration !== ""
          ? `${label} · ${duration} · ${formatBytes(activeMedia.size)}`
          : `${label} · ${formatBytes(activeMedia.size)}`;
    }
  } else if (activeText !== null && activeText.sourcePreview !== null) {
    subheaderFacts = `${previewKindLabel(activeText.sourcePreview)} · ${formatBytes(activeText.size)}`;
  }

  const openInVsCode = useCallback(() => {
    if (!cwd || instanceId !== null || !IS_ELECTRON) return;
    void backendFor(null).openProject(cwd, "vscode").catch(() => {});
  }, [cwd, instanceId]);

  const copyPathText = activeDisplay
    ? activeReady?.outsideProject && activeReady.absPath
      ? activeReady.absPath
      : activeDisplay.full
    : "";

  return (
    <section
      ref={undefined}
      aria-label="Editor pane"
      data-editor-pane
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
    >
      {/* Top chrome: open-file tab strip + pane actions */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-raised/70 px-2 py-1">
        <div
          role="tablist"
          aria-label="Open files"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {openFiles.length === 0 ? (
            <span className="px-1.5 text-xs font-semibold text-ink-mid">Editor</span>
          ) : (
            openFiles.map((entry) => {
              const isSelected = entry.path === activePath;
              const buf = buffers[entry.path];
              const isDirty =
                buf?.status === "ready" &&
                buf.kind === "text" &&
                buf.content !== buf.savedContent;
              const { base, full } =
                buf?.status === "ready" && buf.outsideProject && buf.absPath
                  ? splitEditorPath(buf.absPath, cwd, true)
                  : splitEditorPath(entry.path, cwd, false);
              return (
                <div
                  key={entry.path}
                  role="tab"
                  aria-selected={isSelected}
                  title={full}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeEditorFile(tabId, entry.path);
                    }
                  }}
                  className={cn(
                    "group flex max-w-[13rem] shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                    isSelected
                      ? "border-line bg-surface text-ink shadow-xs"
                      : "border-transparent text-ink-dim hover:bg-hover/60 hover:text-ink",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => selectEditorFile(tabId, entry.path)}
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    <FileIcon path={entry.path} />
                    <span className="truncate font-mono">{base}</span>
                  </button>
                  {isDirty && (
                    <span
                      aria-label="Unsaved changes"
                      title="Unsaved changes"
                      className="size-1.5 shrink-0 rounded-full bg-copper"
                    />
                  )}
                  <button
                    type="button"
                    aria-label={`Close ${base}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeEditorFile(tabId, entry.path);
                    }}
                    className={cn(
                      "ml-0.5 rounded p-0.5 text-ink-faint transition-colors hover:bg-hover hover:text-ink",
                      !isSelected && "opacity-60 group-hover:opacity-100",
                    )}
                  >
                    <IconClose className="size-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeReady !== null && (
            <>
              {activeText !== null && showingTextSource && !isTextReadOnly && (
                <Button
                  size="xs"
                  variant={activeDirty ? "solid" : "ghost"}
                  tone={activeDirty ? "signal" : "neutral"}
                  disabled={activeText.saving || (!activeDirty && !activeText.externalChanged)}
                  title="Save file (Mod+S)"
                  onClick={() => void handleSave(false)}
                >
                  <IconSave />
                  <span>
                    {activeText.saving
                      ? "Saving…"
                      : activeText.savedFlash
                        ? "Saved"
                        : "Save"}
                  </span>
                </Button>
              )}
              <IconButton
                label="Reload file from disk"
                onClick={() => activePath && void loadFile(activePath, { forceReload: true })}
              >
                <IconRefresh className="size-3.5" />
              </IconButton>
            </>
          )}
          {showingTextSource && (
            <IconButton
              label={wrap ? "Disable line wrap" : "Enable line wrap"}
              pressed={wrap}
              onClick={() => setWrap(!wrap)}
            >
              <IconWrap />
            </IconButton>
          )}
          {showingTextSource &&
            activeText !== null &&
            activeText.scope === "project" &&
            !activeText.outsideProject &&
            !chat &&
            activePath && (
              <IconButton
                label="View in Diff pane"
                onClick={() => openDiffPane(tabId, { scope: "branch", selectedPath: activePath })}
              >
                <IconDiffJump />
              </IconButton>
            )}
          {posture !== "sheet" && (
            <IconButton
              label={fullscreen ? "Exit fullscreen editor" : "Expand editor to full column"}
              pressed={fullscreen}
              onClick={() => setEditorPaneFullscreen(tabId, !fullscreen)}
            >
              <IconFullscreen active={fullscreen} />
            </IconButton>
          )}
          <IconButton label="Close editor pane" onClick={() => closeEditorPane(tabId)}>
            <IconClose />
          </IconButton>
        </div>
      </div>

      {/* Subheader: relative file breadcrumb, facts, toggle, copy path, VS Code jump */}
      {activeDisplay !== null && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-sunken/60 px-3 py-1 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-mono">
            <FileIcon path={activeDisplay.full} />
            {activeDisplay.dir !== "" && (
              <span className="truncate text-ink-faint">
                {activeDisplay.dir.endsWith("/") ? activeDisplay.dir : `${activeDisplay.dir}/`}
              </span>
            )}
            <span className="shrink-0 font-medium text-ink">{activeDisplay.base}</span>
            {selectionLabel !== "" && (
              <span className="shrink-0 rounded bg-hover px-1 py-0.5 text-[11px] leading-none text-iris">
                {selectionLabel}
              </span>
            )}
            {isLocalFile && (
              <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-ink-dim">
                Read-only
              </span>
            )}
            {isOutsideProject && (
              <>
                <span
                  className={cn(
                    "shrink-0 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none",
                    isTextReadOnly ? "bg-hover text-ink-dim" : "bg-copper/15 text-copper",
                  )}
                >
                  {isTextReadOnly ? "Read-only" : "Outside project"}
                </span>
                {showingTextSource && (
                  <IconButton
                    label={
                      isTextReadOnly
                        ? "Edit file"
                        : activeDirty
                          ? "Save or reload to return to read-only"
                          : "Return to read-only"
                    }
                    pressed={!isTextReadOnly}
                    tone={isTextReadOnly ? "neutral" : "copper"}
                    className={
                      !isTextReadOnly && !activeDirty ? "text-copper" : undefined
                    }
                    disabled={!isTextReadOnly && activeDirty}
                    onClick={() => {
                      if (!activePath) return;
                      setBuffers((prev) => {
                        const cur = prev[activePath];
                        if (
                          !cur ||
                          cur.status !== "ready" ||
                          cur.kind !== "text" ||
                          !cur.outsideProject ||
                          cur.scope !== "project"
                        ) {
                          return prev;
                        }
                        if (cur.editingUnlocked && cur.content !== cur.savedContent) return prev;
                        return {
                          ...prev,
                          [activePath]: {
                            ...cur,
                            editingUnlocked: !cur.editingUnlocked,
                            error: null,
                          },
                        };
                      });
                    }}
                  >
                    <IconPencil className="size-3.5" />
                  </IconButton>
                )}
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[11px] text-ink-faint">
            {subheaderFacts !== null && (
              <span className="font-mono tabular-nums text-ink-faint" data-editor-facts>
                {subheaderFacts}
              </span>
            )}
            {previewToggleVisible && activePath && (
              <div
                role="group"
                aria-label="Editor preview mode"
                className="flex shrink-0 items-center rounded-md border border-line bg-surface/70 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={activePreviewMode === "preview"}
                  onClick={() =>
                    setPreviewModes((prev) => ({ ...prev, [activePath]: "preview" }))
                  }
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                    activePreviewMode === "preview"
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink",
                  )}
                >
                  Preview
                </button>
                <button
                  type="button"
                  aria-pressed={activePreviewMode === "source"}
                  onClick={() => setPreviewModes((prev) => ({ ...prev, [activePath]: "source" }))}
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                    activePreviewMode === "source"
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink",
                  )}
                >
                  Source
                </button>
              </div>
            )}
            {showingTextSource && (
              <span className="font-mono tabular-nums">{`Ln ${cursor.line}, Col ${cursor.col}`}</span>
            )}
            <CopyButton text={copyPathText} label="Copy path" doneLabel="Copied" />
            {IS_ELECTRON &&
              instanceId === null &&
              !chat &&
              !isOutsideProject &&
              !activeIsLocal &&
              cwd && (
                <button
                  type="button"
                  onClick={openInVsCode}
                  className="font-mono text-[11px] text-ink-dim transition-colors hover:text-ink"
                  title="Open project in VS Code"
                >
                  VS Code ↗
                </button>
              )}
          </div>
        </div>
      )}

      {/* External change / optimistic mtime conflict banner */}
      {activeText !== null && activeText.externalChanged && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-copper/30 bg-copper/10 px-3 py-1.5 text-xs text-copper"
        >
          <span>This file changed on disk since you opened it.</span>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              tone="neutral"
              onClick={() => activePath && void loadFile(activePath, { forceReload: true })}
            >
              Reload from disk
            </Button>
            {activeDirty && (
              <Button
                size="xs"
                variant="solid"
                tone="copper"
                onClick={() => void handleSave(true)}
              >
                Overwrite anyway
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Save/reload error banner for ready buffers (text and media) */}
      {activeReady !== null && activeReady.error !== null && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-rose/30 bg-rose/10 px-3 py-1.5 text-xs text-rose"
        >
          <span className="min-w-0 truncate">{activeReady.error}</span>
          <button
            type="button"
            className="shrink-0 font-mono text-[11px] underline"
            onClick={() =>
              activePath &&
              setBuffers((prev) => {
                const cur = prev[activePath];
                if (!cur || cur.status !== "ready") return prev;
                return { ...prev, [activePath]: { ...cur, error: null } };
              })
            }
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main editor/viewer canvas / loading / error / empty state */}
      {activePath === null ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          {sessionFiles.length > 0 || isGuest ? (
            <div className="mx-auto w-full max-w-md space-y-5 pt-4">
              {sessionFiles.length > 0 && (
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-ink">Files touched in this session</p>
                    <p className="mt-0.5 text-xs text-ink-dim">
                      Pick a file below, or click any file link in the transcript.
                    </p>
                  </div>
                  <div className="divide-y divide-line-soft/60 overflow-hidden rounded-lg border border-line bg-sunken/70">
                    {sessionFiles.slice(0, 24).map((file) => {
                      const { base, dir } = splitEditorPath(file.path, cwd, false);
                      return (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() => openEditorPane(tabId, { path: file.path })}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-hover/70"
                        >
                          <FileIcon path={file.path} />
                          <span className="shrink-0 font-mono font-medium text-ink">{base}</span>
                          {dir !== "" && (
                            <span className="min-w-0 flex-1 truncate font-mono text-ink-faint">
                              {dir.endsWith("/") ? dir : `${dir}/`}
                            </span>
                          )}
                          <span
                            className={cn(
                              "shrink-0 rounded px-1 py-0.5 font-mono text-[10px] leading-none",
                              file.kind === "edit"
                                ? "bg-copper/15 text-copper"
                                : "bg-hover text-ink-faint",
                            )}
                          >
                            {file.kind === "edit" ? "edited" : "read"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {isGuest && (
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-ink">Session files (read-only)</p>
                    <p className="mt-0.5 text-xs text-ink-dim">
                      Pick a file or click any file link in the transcript to inspect it (read-only).
                    </p>
                  </div>
                  <input
                    type="search"
                    value={guestFileFilter}
                    onChange={(e) => setGuestFileFilter(e.target.value)}
                    placeholder="Filter session files…"
                    aria-label="Filter session files"
                    className="w-full rounded-md border border-line bg-sunken px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
                  />
                  {guestFiles.status === "loading" ? (
                    <p className="text-xs text-ink-dim">Loading files…</p>
                  ) : guestFiles.status === "error" ? (
                    <p className="text-xs text-rose">Could not list session files.</p>
                  ) : filteredGuestFiles.length === 0 ? (
                    <Empty
                      title={guestFiles.list.length === 0 ? "No files found" : "No matching files"}
                      hint={
                        guestFiles.list.length === 0
                          ? "Pick a file or click any file link in the transcript to inspect it (read-only)."
                          : `No session files match “${guestFileFilter}”.`
                      }
                    />
                  ) : (
                    <div className="divide-y divide-line-soft/60 overflow-hidden rounded-lg border border-line bg-sunken/70">
                      {filteredGuestFiles.map((filePath) => {
                        const { base, dir } = splitEditorPath(filePath, "", false);
                        return (
                          <button
                            key={filePath}
                            type="button"
                            onClick={() => openEditorPane(tabId, { path: filePath })}
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-hover/70"
                          >
                            <FileIcon path={filePath} />
                            <span className="shrink-0 font-mono font-medium text-ink">{base}</span>
                            {dir !== "" && (
                              <span className="min-w-0 flex-1 truncate font-mono text-ink-faint">
                                {dir.endsWith("/") ? dir : `${dir}/`}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <Empty
                title="No file open"
                hint="Click any file link in the transcript or a tool card to inspect and edit it here."
              />
            </div>
          )}
        </div>
      ) : activeBuffer === undefined || activeBuffer.status === "loading" ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-ink-dim">
          Loading file…
        </div>
      ) : activeBuffer.status === "error" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <Empty title={activeBuffer.message} hint={activeBuffer.detail} />
          <div className="flex items-center gap-2">
            {(activeBuffer.reason === "read-error" || activeBuffer.reason === undefined) && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void loadFile(activePath, { forceReload: true })}
              >
                Retry
              </Button>
            )}
            {activeBuffer.reason === "outside" &&
              !activeIsLocal &&
              IS_ELECTRON &&
              instanceId === null && (
                <Button
                  size="xs"
                  variant="solid"
                  tone="signal"
                  onClick={() => openSettings("safety", "host-access")}
                >
                  Open settings
                </Button>
              )}
          </div>
        </div>
      ) : showingViewer ? (
        activeMedia !== null ? (
          activeMedia.previewKind === "image" ? (
            <div
              className="relative min-h-0 flex-1 overflow-auto"
              data-editor-viewer="image"
            >
              <div
                role="group"
                aria-label="Image zoom"
                className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-md border border-line bg-surface/90 p-0.5 shadow-xs backdrop-blur-sm"
              >
                <button
                  type="button"
                  aria-pressed={imageFit === "fit"}
                  onClick={() => setImageFit("fit")}
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                    imageFit === "fit"
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink",
                  )}
                >
                  Fit
                </button>
                <button
                  type="button"
                  aria-pressed={imageFit === "actual"}
                  onClick={() => setImageFit("actual")}
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                    imageFit === "actual"
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink",
                  )}
                >
                  100%
                </button>
              </div>
              <ImagePreview
                key={activePath ?? activeMedia.blobUrl}
                url={activeMedia.blobUrl}
                blob={activeMedia.blob}
                mime={activeMedia.mime}
                animated={activeMedia.animated}
                alt={`${activeDisplay?.base ?? "Image"} preview`}
                fit={imageFit}
                onDimensions={(dims) => {
                  if (activePath) {
                    setImageDims({ path: activePath, width: dims.width, height: dims.height });
                  }
                }}
              />
            </div>
          ) : (
            <div
              className="flex min-h-0 flex-1 items-center justify-center p-4"
              data-editor-viewer={activeMedia.previewKind}
            >
              <NativeMediaPreview
                key={activePath ?? activeMedia.blobUrl}
                kind={activeMedia.previewKind}
                url={activeMedia.blobUrl}
                mime={activeMedia.mime}
                active={painting}
                onDuration={(seconds) => {
                  if (activePath) setMediaDuration({ path: activePath, seconds });
                }}
              />
            </div>
          )
        ) : activeText !== null && activeText.sourcePreview !== null ? (
          activeText.sourcePreview === "svg" ? (
            <div
              className="flex min-h-0 flex-1 overflow-auto p-4"
              data-editor-viewer="svg"
            >
              <div className="preview-media-center h-full w-full min-h-0">
                <SvgPreview text={activeText.content} />
              </div>
            </div>
          ) : activeText.sourcePreview === "html" ? (
            <div
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              data-editor-viewer="html"
            >
              <HtmlPreview
                html={activeText.content}
                title={activePath ?? "HTML preview"}
              />
            </div>
          ) : (
            <div
              className="min-h-0 flex-1 overflow-auto"
              data-editor-viewer="markdown"
            >
              <MarkdownPreview
                text={activeText.content}
                className="mx-auto max-w-[48rem] px-4 py-4"
              />
            </div>
          )
        ) : null
      ) : (
        activeText !== null && (
          <CodeEditorSurface
            fileKey={activePath}
            content={activeText.content}
            resetNonce={activeText.resetNonce}
            wrap={wrap}
            readOnly={isTextReadOnly}
            selection={activeEntry?.selection ?? null}
            jumpNonce={jumpNonce}
            onChange={handleChange}
            onSave={() => void handleSave(false)}
            onCursorChange={setCursor}
          />
        )
      )}
    </section>
  );
}

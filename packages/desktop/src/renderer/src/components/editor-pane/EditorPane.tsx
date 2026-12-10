import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ProjectFileReadResult } from "@omp-ui/core/types";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import { splitDisplayPath } from "../../lib/exchange-changes";
import { collectSessionFiles, formatLineRangeSuffix } from "../../lib/file-links";
import { formatBytes } from "../../lib/format";
import { IS_ELECTRON } from "../../lib/platform";
import { projectKey } from "../../lib/project-key";
import { findOwner, sessionCwd, useStore } from "../../store";
import { FileIcon } from "../FileIcon";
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

type FileBufferState =
  | { status: "loading" }
  | {
      status: "ready";
      displayPath: string;
      absPath: string;
      outsideProject: boolean;
      editingUnlocked: boolean;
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
      status: "error";
      reason?: Extract<ProjectFileReadResult, { ok: false }>["reason"];
      message: string;
      detail?: string;
    };

function splitEditorPath(
  filePath: string,
  cwd: string | undefined,
  outsideProject: boolean,
): { base: string; dir: string; full: string } {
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

function formatReadError(result: Extract<ProjectFileReadResult, { ok: false }>): {
  message: string;
  detail?: string;
} {
  switch (result.reason) {
    case "not-found":
      return { message: "File not found on disk.", detail: "It may have been moved, renamed, or deleted." };
    case "outside":
      return {
        message: "Outside project root.",
        detail: "The built-in editor only opens files inside this session's project or repository.",
      };
    case "not-file":
      return { message: "Path is not a regular file." };
    case "binary":
      return {
        message: "Binary file cannot be edited here.",
        detail: `Size: ${formatBytes(result.size)}`,
      };
    case "too-large":
      return {
        message: "File is too large for the built-in editor.",
        detail: `${formatBytes(result.size)} exceeds the ${formatBytes(result.maxBytes)} limit.`,
      };
    case "read-error":
      return { message: "Could not read file.", detail: result.message };
  }
}

/**
 * Built-in split Editor pane (#1437):
 * - Multi-file open tab strip with FileIcon, dirty dot, and close button
 * - CodeMirror 6 editor with Shiki syntax highlighting matching the active theme
 * - Jump-to-line/range highlighting from transcript file links and tool cards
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

  const openFiles = editorPane?.openFiles ?? [];
  const activePath = editorPane?.activePath ?? null;
  const fullscreen = editorPane?.fullscreen === true;
  const jumpNonce = editorPane?.jumpNonce ?? 0;

  const activeEntry = useMemo(
    () => openFiles.find((f) => f.path === activePath) ?? null,
    [openFiles, activePath],
  );

  // Per-file buffer state keyed by normalized path.
  const [buffers, setBuffers] = useState<Record<string, FileBufferState>>({});
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;

  const [cursor, setCursor] = useState<EditorCursorPos>({ line: 1, col: 1 });
  const loadTokenRef = useRef<Record<string, number>>({});
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Drop buffers for closed file tabs to keep memory bounded.
  useEffect(() => {
    const openSet = new Set(openFiles.map((f) => f.path));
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

  const loadFile = useCallback(
    async (filePath: string, opts?: { forceReload?: boolean; silent?: boolean }) => {
      if (!cwd) {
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

      try {
        const result = await backendFor(instanceId).readProjectFile(cwd, filePath);
        if (loadTokenRef.current[filePath] !== token) return;
        if (!result.ok) {
          const formatted = formatReadError(result);
          setBuffers((prev) => {
            const existing = prev[filePath];
            const dirty =
              existing?.status === "ready" && existing.content !== existing.savedContent;
            if (existing?.status === "ready" && (opts?.silent || dirty)) {
              return {
                ...prev,
                [filePath]: { ...existing, reloading: false, error: formatted.message },
              };
            }
            return {
              ...prev,
              [filePath]: { status: "error", reason: result.reason, ...formatted },
            };
          });
          return;
        }

        const outsideProject = result.outsideProject === true;
        const canonicalKey = result.path || filePath;
        if (canonicalKey !== filePath) {
          renameEditorFileKey(tabId, filePath, canonicalKey);
        }

        setBuffers((prev) => {
          const canonicalExisting =
            canonicalKey !== filePath ? prev[canonicalKey] : undefined;
          if (canonicalExisting?.status === "ready" && !opts?.forceReload) {
            const next: Record<string, FileBufferState> = { ...prev };
            delete next[filePath];
            const dirty = canonicalExisting.content !== canonicalExisting.savedContent;
            const unchanged =
              Math.abs(canonicalExisting.mtimeMs - result.mtimeMs) <= 1 &&
              canonicalExisting.savedContent === result.content;
            if (unchanged) {
              next[canonicalKey] = { ...canonicalExisting, reloading: false };
            } else if (dirty) {
              next[canonicalKey] = {
                ...canonicalExisting,
                reloading: false,
                externalChanged: true,
              };
            } else {
              next[canonicalKey] = {
                ...canonicalExisting,
                displayPath: result.path,
                absPath: result.absPath,
                outsideProject,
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
            existing?.status === "ready" && existing.content !== existing.savedContent;

          // On silent background check (e.g. after agent edit), never overwrite dirty user edits.
          if (opts?.silent && existing?.status === "ready") {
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
            : existing?.status === "ready" && existing.outsideProject
              ? existing.editingUnlocked
              : false;

          const next: Record<string, FileBufferState> = { ...prev };
          if (canonicalKey !== filePath) delete next[filePath];
          next[canonicalKey] = {
            status: "ready",
            displayPath: result.path,
            absPath: result.absPath,
            outsideProject,
            editingUnlocked,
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
          const dirty =
            existing?.status === "ready" && existing.content !== existing.savedContent;
          if (existing?.status === "ready" && (opts?.silent || dirty)) {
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
  const activeDirty =
    activeBuffer?.status === "ready" && activeBuffer.content !== activeBuffer.savedContent;
  const isOutside = activeBuffer?.status === "ready" && activeBuffer.outsideProject;
  const isReadOnly = isOutside && !activeBuffer.editingUnlocked;

  const handleChange = useCallback(
    (nextContent: string) => {
      if (!activePath) return;
      setBuffers((prev) => {
        const cur = prev[activePath];
        if (!cur || cur.status !== "ready") return prev;
        if (cur.outsideProject && !cur.editingUnlocked) return prev;
        if (cur.content === nextContent) return prev;
        return {
          ...prev,
          [activePath]: { ...cur, content: nextContent, savedFlash: false, error: null },
        };
      });
    },
    [activePath],
  );

  const handleSave = useCallback(
    async (forceOverwrite = false) => {
      if (!cwd || !activePath) return;
      const cur = buffersRef.current[activePath];
      if (!cur || cur.status !== "ready" || cur.saving) return;
      if (cur.outsideProject && !cur.editingUnlocked) return;
      if (!forceOverwrite && cur.content === cur.savedContent && !cur.externalChanged) return;

      const contentToWrite = cur.content;
      const expectedMtime = forceOverwrite ? null : cur.mtimeMs;
      const unlockedOutsideAbsPath = cur.outsideProject ? cur.absPath : null;

      setBuffers((prev) => {
        const latest = prev[activePath];
        if (!latest || latest.status !== "ready") return prev;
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
            if (!latest || latest.status !== "ready") return prev;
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
          if (!latest || latest.status !== "ready") return prev;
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
            if (!latest || latest.status !== "ready" || !latest.savedFlash) return prev;
            return { ...prev, [activePath]: { ...latest, savedFlash: false } };
          });
        }, 1600);
      } catch (err) {
        setBuffers((prev) => {
          const latest = prev[activePath];
          if (!latest || latest.status !== "ready") return prev;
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
    [cwd, activePath, instanceId],
  );

  // Session-touched files for the helpful empty state when no file is open yet.
  const sessionFiles = useMemo(() => collectSessionFiles(items, cwd).files, [items, cwd]);

  const activeDisplay =
    activeBuffer?.status === "ready"
      ? splitEditorPath(
          activeBuffer.outsideProject ? activeBuffer.absPath : activeBuffer.displayPath,
          cwd,
          activeBuffer.outsideProject,
        )
      : activePath
        ? splitDisplayPath(activePath, cwd)
        : null;

  const selectionLabel = formatLineRangeSuffix(
    activeEntry?.selection?.line,
    activeEntry?.selection?.endLine,
  );

  const openInVsCode = useCallback(() => {
    if (!cwd || instanceId !== null || !IS_ELECTRON) return;
    void backendFor(null).openProject(cwd, "vscode").catch(() => {});
  }, [cwd, instanceId]);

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
              const isDirty = buf?.status === "ready" && buf.content !== buf.savedContent;
              const { base, full } =
                buf?.status === "ready" && buf.outsideProject
                  ? splitEditorPath(buf.absPath, cwd, true)
                  : splitDisplayPath(entry.path, cwd);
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
          {activeBuffer?.status === "ready" && (
            <>
              {!isReadOnly && (
                <Button
                  size="xs"
                  variant={activeDirty ? "solid" : "ghost"}
                  tone={activeDirty ? "signal" : "neutral"}
                  disabled={activeBuffer.saving || (!activeDirty && !activeBuffer.externalChanged)}
                  title="Save file (Mod+S)"
                  onClick={() => void handleSave(false)}
                >
                  <IconSave />
                  <span>
                    {activeBuffer.saving
                      ? "Saving…"
                      : activeBuffer.savedFlash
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
          <IconButton
            label={wrap ? "Disable line wrap" : "Enable line wrap"}
            pressed={wrap}
            onClick={() => setWrap(!wrap)}
          >
            <IconWrap />
          </IconButton>
          {!chat && !isOutside && activePath && (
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

      {/* Subheader: relative file breadcrumb, selection badge, copy path, VS Code jump */}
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
            {isOutside && (
              <>
                <span
                  className={cn(
                    "shrink-0 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none",
                    isReadOnly ? "bg-hover text-ink-dim" : "bg-copper/15 text-copper",
                  )}
                >
                  {isReadOnly ? "Read-only" : "Outside project"}
                </span>
                <IconButton
                  label={
                    isReadOnly
                      ? "Edit file"
                      : activeDirty
                        ? "Save or reload to return to read-only"
                        : "Return to read-only"
                  }
                  pressed={!isReadOnly}
                  tone={isReadOnly ? "neutral" : "copper"}
                  className={!isReadOnly && !activeDirty ? "text-copper" : undefined}
                  disabled={!isReadOnly && activeDirty}
                  onClick={() => {
                    if (!activePath) return;
                    setBuffers((prev) => {
                      const cur = prev[activePath];
                      if (!cur || cur.status !== "ready" || !cur.outsideProject) return prev;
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
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[11px] text-ink-faint">
            {activeBuffer?.status === "ready" && (
              <span className="font-mono tabular-nums">{`Ln ${cursor.line}, Col ${cursor.col}`}</span>
            )}
            <CopyButton
              text={isOutside ? activeBuffer.absPath : activeDisplay.full}
              label="Copy path"
              doneLabel="Copied"
            />
            {IS_ELECTRON && instanceId === null && !chat && !isOutside && cwd && (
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
      {activeBuffer?.status === "ready" && activeBuffer.externalChanged && (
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

      {/* Save error banner */}
      {activeBuffer?.status === "ready" && activeBuffer.error !== null && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-rose/30 bg-rose/10 px-3 py-1.5 text-xs text-rose"
        >
          <span className="min-w-0 truncate">{activeBuffer.error}</span>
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

      {/* Main editor canvas / loading / error / empty state */}
      {activePath === null ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          {sessionFiles.length > 0 ? (
            <div className="mx-auto w-full max-w-md space-y-3 pt-4">
              <div>
                <p className="text-xs font-semibold text-ink">Files touched in this session</p>
                <p className="mt-0.5 text-xs text-ink-dim">
                  Pick a file below, or click any file link in the transcript.
                </p>
              </div>
              <div className="divide-y divide-line-soft/60 overflow-hidden rounded-lg border border-line bg-sunken/70">
                {sessionFiles.slice(0, 24).map((file) => {
                  const { base, dir } = splitDisplayPath(file.path, cwd);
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
                          {dir}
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
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void loadFile(activePath, { forceReload: true })}
            >
              Retry
            </Button>
            {activeBuffer.reason === "outside" && IS_ELECTRON && instanceId === null && (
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
      ) : (
        <CodeEditorSurface
          fileKey={activePath}
          content={activeBuffer.content}
          resetNonce={activeBuffer.resetNonce}
          wrap={wrap}
          readOnly={isReadOnly}
          selection={activeEntry?.selection ?? null}
          jumpNonce={jumpNonce}
          onChange={handleChange}
          onSave={() => void handleSave(false)}
          onCursorChange={setCursor}
        />
      )}
    </section>
  );
}

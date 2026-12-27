import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  isLocalUri,
  isValidLocalRelativeName,
  localUriForValue,
  localValueFromUri,
} from "@omp-ui/core/local-uri";
import { MAX_CHECK_PROJECT_FILES } from "@omp-ui/core/project-files-limit";
import { backendFor } from "../backend";
import {
  classifyFileTool,
  collectSessionFiles,
  EMPTY_SESSION_FILE_INDEX,
  type FileLinkTarget,
  type LinkCandidate,
  type SessionFileIndex,
} from "../lib/file-links";
import type { RenderItem, ToolItem } from "../lib/transcript";
import { projectKey } from "../lib/project-key";
import { findOwner, sessionCwd, useStore } from "../store";
import {
  MarkdownFileLinkContext,
  type MarkdownFileLinkContextValue,
} from "./MarkdownFileLinkContext";

const NO_ITEMS: never[] = [];
const EMPTY_EXISTING_FILES: ReadonlySet<string> = new Set<string>();
const VERIFY_COALESCE_MS = 32;
const MAX_KNOWN_CANDIDATES = 1024;

function sameSessionFileIndex(a: SessionFileIndex, b: SessionFileIndex): boolean {
  if (a.files.length !== b.files.length) return false;
  for (let i = 0; i < a.files.length; i++) {
    if (
      a.files[i]!.path !== b.files[i]!.path ||
      a.files[i]!.kind !== b.files[i]!.kind ||
      a.files[i]!.scope !== b.files[i]!.scope
    ) {
      return false;
    }
  }
  return true;
}

function candidateForCanonicalKey(path: string): LinkCandidate | null {
  if (!path) return null;
  if (isLocalUri(path)) return { scope: "local", path };
  return { scope: "project", path };
}


function countSettledItems(items: readonly RenderItem[]): number {
  let count = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind === "tool") {
      if (item.status !== "running") count += 1;
    } else if (item.kind === "assistant") {
      if (item.streaming !== true) count += 1;
    } else {
      count += 1;
    }
  }
  return count;
}

/**
 * Provides session-scoped file link resolution, coalesced host disk
 * verification for unindexed inline-code candidates (#1538, #1757), and
 * editor-pane opening for every Markdown transcript surface and tool card
 * inside one rpc-ui tab (#1436).
 */
export function MarkdownFileLinkProvider({
  tabId,
  children,
}: {
  tabId: string;
  children: ReactNode;
}) {
  const items = useStore((s) => s.rpc[tabId]?.items ?? NO_ITEMS);
  const { projectCwd, instanceId } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      return {
        projectCwd: sessionCwd(owner?.record),
        instanceId: owner?.instanceId ?? null,
      };
    }),
  );
  const projKey = projectCwd === undefined ? undefined : projectKey(instanceId, projectCwd);
  const branchDiffRevision = useStore((s) => (projKey ? (s.branchDiffRevision[projKey] ?? 0) : 0));
  const allowOutside = useStore(
    (s) => instanceId === null && s.state?.editorAllowOutsideProject === true,
  );

  const sessionFilesRef = useRef<SessionFileIndex>(EMPTY_SESSION_FILE_INDEX);
  const prevFileToolsRef = useRef<{ projectCwd: string | undefined; tools: ToolItem[] }>({
    projectCwd: undefined,
    tools: [],
  });
  const sessionFiles = useMemo(() => {
    const prevTools = prevFileToolsRef.current;
    if (prevTools.projectCwd === projectCwd) {
      let idx = 0;
      let same = true;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        if (item.kind !== "tool" || item.status === "error" || classifyFileTool(item.name) === null) {
          continue;
        }
        if (idx >= prevTools.tools.length || prevTools.tools[idx] !== item) {
          same = false;
          break;
        }
        idx += 1;
      }
      if (same && idx === prevTools.tools.length) {
        return sessionFilesRef.current;
      }
    }
    const nextTools: ToolItem[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.kind === "tool" && item.status !== "error" && classifyFileTool(item.name) !== null) {
        nextTools.push(item);
      }
    }
    prevFileToolsRef.current = { projectCwd, tools: nextTools };
    const next = collectSessionFiles(nextTools, projectCwd);
    if (sameSessionFileIndex(sessionFilesRef.current, next)) {
      return sessionFilesRef.current;
    }
    sessionFilesRef.current = next;
    return next;
  }, [items, projectCwd]);

  const settledItemCount = useMemo(() => countSettledItems(items), [items]);

  const [existingFiles, setExistingFiles] = useState<ReadonlySet<string>>(EMPTY_EXISTING_FILES);
  const existingFilesRef = useRef<ReadonlySet<string>>(EMPTY_EXISTING_FILES);
  const cacheRef = useRef<Map<string, boolean>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<Map<string, LinkCandidate>>(new Map());
  const knownCandidatesRef = useRef<Map<string, LinkCandidate>>(new Map());
  const projectEpochRef = useRef(0);
  const localEpochRef = useRef(0);
  const flushTimerRef = useRef<number | null>(null);
  const prevOwnerRef = useRef<{ projectCwd: string | undefined; instanceId: string | null }>({
    projectCwd,
    instanceId,
  });
  const prevRevisionRef = useRef<number>(branchDiffRevision);
  const prevAllowOutsideRef = useRef<boolean>(allowOutside);
  const prevSettledItemCountRef = useRef<number>(settledItemCount);

  const clearTimer = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const flush = useCallback(() => {
    clearTimer();
    if (pendingRef.current.size === 0) return;

    const allPending = [...pendingRef.current.values()];
    pendingRef.current.clear();
    const projectEpoch = projectEpochRef.current;
    const localEpoch = localEpochRef.current;
    const host = backendFor(instanceId);

    const failChunk = (keys: readonly string[]) => {
      for (const key of keys) {
        inFlightRef.current.delete(key);
        cacheRef.current.set(key, false);
      }
      setExistingFiles((prev) => {
        let changed = false;
        for (const key of keys) {
          if (prev.has(key)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = new Set(prev);
        for (const key of keys) next.delete(key);
        return next;
      });
    };

    const succeedChunk = (
      keys: readonly string[],
      found: ReadonlySet<string>,
      epochRef: { current: number },
      epoch: number,
    ) => {
      if (epochRef.current !== epoch) return;
      for (const key of keys) {
        inFlightRef.current.delete(key);
        cacheRef.current.set(key, found.has(key));
      }
      setExistingFiles((prev) => {
        let changed = false;
        for (const key of keys) {
          const exists = found.has(key);
          if (exists ? !prev.has(key) : prev.has(key)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = new Set(prev);
        for (const key of keys) {
          if (found.has(key)) next.add(key);
          else next.delete(key);
        }
        return next;
      });
    };

    const projectCandidates = allPending.filter((candidate) => candidate.scope === "project");
    const guestSession = useStore.getState().state?.guestSession ?? null;
    if (projectCandidates.length > 0) {
      if (guestSession !== null) {
        for (let i = 0; i < projectCandidates.length; i += MAX_CHECK_PROJECT_FILES) {
          const chunk = projectCandidates.slice(i, i + MAX_CHECK_PROJECT_FILES);
          const keys = chunk.map((candidate) => candidate.path);
          for (const key of keys) inFlightRef.current.add(key);
          let promise: Promise<string[]>;
          try {
            promise = backendFor(null).nativeShareCheckFiles(
              useStore.getState().activeTabId ?? guestSession.tabId,
              chunk.map((candidate) => candidate.path),
            );
          } catch {
            failChunk(keys);
            continue;
          }
          void promise.then(
            (existing) => {
              if (projectEpochRef.current !== projectEpoch) return;
              succeedChunk(keys, new Set(existing), projectEpochRef, projectEpoch);
            },
            () => {
              if (projectEpochRef.current !== projectEpoch) return;
              failChunk(keys);
            },
          );
        }
      } else if (!projectCwd || typeof host.checkProjectFiles !== "function") {
        failChunk(projectCandidates.map((candidate) => candidate.path));
      } else {
        for (let i = 0; i < projectCandidates.length; i += MAX_CHECK_PROJECT_FILES) {
          const chunk = projectCandidates.slice(i, i + MAX_CHECK_PROJECT_FILES);
          const keys = chunk.map((candidate) => candidate.path);
          for (const key of keys) inFlightRef.current.add(key);

          let promise: Promise<string[]>;
          try {
            promise = host.checkProjectFiles(
              projectCwd,
              chunk.map((candidate) => candidate.path),
            );
          } catch {
            failChunk(keys);
            continue;
          }

          void promise.then(
            (existing) => {
              if (projectEpochRef.current !== projectEpoch) return;
              succeedChunk(keys, new Set(existing), projectEpochRef, projectEpoch);
            },
            () => {
              if (projectEpochRef.current !== projectEpoch) return;
              failChunk(keys);
            },
          );
        }
      }
    }

    const localCandidates = allPending.filter((candidate) => candidate.scope === "local");
    if (localCandidates.length > 0) {
      if (typeof host.checkLocalFiles !== "function") {
        failChunk(localCandidates.map((candidate) => candidate.path));
      } else {
        for (let i = 0; i < localCandidates.length; i += MAX_CHECK_PROJECT_FILES) {
          const chunk = localCandidates.slice(i, i + MAX_CHECK_PROJECT_FILES);
          const keys = chunk.map((candidate) => candidate.path);
          const values = chunk.map((candidate) => localValueFromUri(candidate.path) ?? "");
          for (const key of keys) inFlightRef.current.add(key);

          let promise: Promise<string[]>;
          try {
            promise = host.checkLocalFiles(tabId, values);
          } catch {
            failChunk(keys);
            continue;
          }

          void promise.then(
            (existing) => {
              if (localEpochRef.current !== localEpoch) return;
              const found = new Set<string>();
              for (const value of existing) {
                if (isValidLocalRelativeName(value)) found.add(localUriForValue(value));
              }
              succeedChunk(keys, found, localEpochRef, localEpoch);
            },
            () => {
              if (localEpochRef.current !== localEpoch) return;
              failChunk(keys);
            },
          );
        }
      }
    }
  }, [clearTimer, instanceId, projectCwd, tabId]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current === null) {
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null;
        flush();
      }, VERIFY_COALESCE_MS);
    }
  }, [flush]);

  const requestVerify = useCallback(
    (candidates: readonly LinkCandidate[]) => {
      if (candidates.length === 0) return;
      let queued = false;
      for (const candidate of candidates) {
        if (!candidate.path) continue;
        if (candidate.scope === "local" && localValueFromUri(candidate.path) === null) continue;
        if (!knownCandidatesRef.current.has(candidate.path)) {
          if (knownCandidatesRef.current.size >= MAX_KNOWN_CANDIDATES) {
            const oldest = knownCandidatesRef.current.keys().next().value;
            if (oldest !== undefined) knownCandidatesRef.current.delete(oldest);
          }
        }
        knownCandidatesRef.current.set(candidate.path, candidate);
        if (
          cacheRef.current.has(candidate.path) ||
          inFlightRef.current.has(candidate.path) ||
          pendingRef.current.has(candidate.path)
        ) {
          continue;
        }
        pendingRef.current.set(candidate.path, candidate);
        queued = true;
      }
      if (queued) scheduleFlush();
    },
    [scheduleFlush],
  );

  // Reset caches before child passive effects run whenever the owning project
  // or instance changes, so re-triggered child requestVerify calls start clean.
  useLayoutEffect(() => {
    const prev = prevOwnerRef.current;
    if (prev.projectCwd === projectCwd && prev.instanceId === instanceId) return;
    prevOwnerRef.current = { projectCwd, instanceId };
    prevRevisionRef.current = branchDiffRevision;
    prevAllowOutsideRef.current = allowOutside;
    prevSettledItemCountRef.current = settledItemCount;
    projectEpochRef.current += 1;
    localEpochRef.current += 1;
    clearTimer();
    cacheRef.current.clear();
    inFlightRef.current.clear();
    pendingRef.current.clear();
    knownCandidatesRef.current.clear();
    setExistingFiles(EMPTY_EXISTING_FILES);
  }, [allowOutside, branchDiffRevision, clearTimer, instanceId, projectCwd, settledItemCount]);

  useLayoutEffect(() => {
    existingFilesRef.current = existingFiles;
  }, [existingFiles]);

  // Re-probe known candidates on branchDiffRevision bumps, outside-project
  // opt-in toggles, or newly settled transcript items without clearing
  // existingFiles synchronously so still-existing links never flicker.
  useLayoutEffect(() => {
    const revisionChanged = prevRevisionRef.current !== branchDiffRevision;
    const allowOutsideChanged = prevAllowOutsideRef.current !== allowOutside;
    const settledChanged = prevSettledItemCountRef.current !== settledItemCount;
    if (!revisionChanged && !allowOutsideChanged && !settledChanged) {
      return;
    }
    prevRevisionRef.current = branchDiffRevision;
    prevAllowOutsideRef.current = allowOutside;
    prevSettledItemCountRef.current = settledItemCount;

    if (revisionChanged || allowOutsideChanged) {
      projectEpochRef.current += 1;
      localEpochRef.current += 1;
      clearTimer();
      cacheRef.current.clear();
      inFlightRef.current.clear();
      pendingRef.current.clear();
      for (const candidate of knownCandidatesRef.current.values()) {
        pendingRef.current.set(candidate.path, candidate);
      }
      for (const key of existingFilesRef.current) {
        const candidate = candidateForCanonicalKey(key);
        if (candidate !== null) pendingRef.current.set(candidate.path, candidate);
      }
      if (pendingRef.current.size > 0) scheduleFlush();
      return;
    }

    // Only settledItemCount changed: re-probe local:// candidates only so
    // project-scoped candidates stay cached across transcript turns.
    localEpochRef.current += 1;
    for (const key of [...cacheRef.current.keys()]) {
      if (isLocalUri(key)) cacheRef.current.delete(key);
    }
    for (const key of [...inFlightRef.current]) {
      if (isLocalUri(key)) inFlightRef.current.delete(key);
    }
    for (const candidate of knownCandidatesRef.current.values()) {
      if (candidate.scope === "local") {
        pendingRef.current.set(candidate.path, candidate);
      }
    }
    for (const key of existingFilesRef.current) {
      const candidate = candidateForCanonicalKey(key);
      if (candidate !== null && candidate.scope === "local") {
        pendingRef.current.set(candidate.path, candidate);
      }
    }
    if (pendingRef.current.size > 0) scheduleFlush();
  }, [allowOutside, branchDiffRevision, clearTimer, scheduleFlush, settledItemCount]);

  useEffect(() => {
    return () => {
      projectEpochRef.current += 1;
      localEpochRef.current += 1;
      clearTimer();
      cacheRef.current.clear();
      inFlightRef.current.clear();
      pendingRef.current.clear();
      knownCandidatesRef.current.clear();
    };
  }, [clearTimer]);

  const openFile = useCallback(
    (target: FileLinkTarget) => {
      useStore.getState().openEditorPane(tabId, {
        path: target.path,
        line: target.line,
        endLine: target.endLine,
      });
    },
    [tabId],
  );

  const value = useMemo<MarkdownFileLinkContextValue>(
    () => ({ projectCwd, sessionFiles, existingFiles, requestVerify, openFile }),
    [projectCwd, sessionFiles, existingFiles, requestVerify, openFile],
  );

  return (
    <MarkdownFileLinkContext.Provider value={value}>
      {children}
    </MarkdownFileLinkContext.Provider>
  );
}

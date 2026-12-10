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
import { MAX_CHECK_PROJECT_FILES } from "@omp-ui/core/project-files-limit";
import { backendFor } from "../backend";
import {
  collectSessionFiles,
  EMPTY_SESSION_FILE_INDEX,
  type FileLinkTarget,
  type SessionFileIndex,
} from "../lib/file-links";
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
    if (a.files[i]!.path !== b.files[i]!.path || a.files[i]!.kind !== b.files[i]!.kind) {
      return false;
    }
  }
  return true;
}

/**
 * Provides session-scoped file link resolution, coalesced host disk
 * verification for unindexed inline-code candidates (#1538), and editor-pane
 * opening for every Markdown transcript surface and tool card inside one
 * rpc-ui tab (#1436).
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
  const sessionFiles = useMemo(() => {
    const next = collectSessionFiles(items, projectCwd);
    if (sameSessionFileIndex(sessionFilesRef.current, next)) {
      return sessionFilesRef.current;
    }
    sessionFilesRef.current = next;
    return next;
  }, [items, projectCwd]);

  const [existingFiles, setExistingFiles] = useState<ReadonlySet<string>>(EMPTY_EXISTING_FILES);
  const existingFilesRef = useRef<ReadonlySet<string>>(EMPTY_EXISTING_FILES);
  const cacheRef = useRef<Map<string, boolean>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<Set<string>>(new Set());
  const knownCandidatesRef = useRef<Set<string>>(new Set());
  const epochRef = useRef(0);
  const flushTimerRef = useRef<number | null>(null);
  const prevOwnerRef = useRef<{ projectCwd: string | undefined; instanceId: string | null }>({
    projectCwd,
    instanceId,
  });
  const prevRevisionRef = useRef<number>(branchDiffRevision);
  const prevAllowOutsideRef = useRef<boolean>(allowOutside);

  const clearTimer = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const flush = useCallback(() => {
    clearTimer();
    if (!projectCwd || pendingRef.current.size === 0) return;

    const host = backendFor(instanceId);
    if (typeof host.checkProjectFiles !== "function") {
      pendingRef.current.clear();
      return;
    }

    const allPending = [...pendingRef.current];
    pendingRef.current.clear();
    const epoch = epochRef.current;

    const failChunk = (chunk: readonly string[]) => {
      for (const p of chunk) {
        inFlightRef.current.delete(p);
        cacheRef.current.set(p, false);
      }
      setExistingFiles((prev) => {
        let changed = false;
        for (const p of chunk) {
          if (prev.has(p)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = new Set(prev);
        for (const p of chunk) next.delete(p);
        return next;
      });
    };

    for (let i = 0; i < allPending.length; i += MAX_CHECK_PROJECT_FILES) {
      const chunk = allPending.slice(i, i + MAX_CHECK_PROJECT_FILES);
      for (const p of chunk) inFlightRef.current.add(p);

      let promise: Promise<string[]>;
      try {
        promise = host.checkProjectFiles(projectCwd, chunk);
      } catch {
        failChunk(chunk);
        continue;
      }

      void promise.then(
        (existing) => {
          if (epochRef.current !== epoch) return;
          const found = new Set(existing);
          for (const p of chunk) {
            inFlightRef.current.delete(p);
            cacheRef.current.set(p, found.has(p));
          }
          setExistingFiles((prev) => {
            let changed = false;
            for (const p of chunk) {
              const exists = found.has(p);
              if (exists ? !prev.has(p) : prev.has(p)) {
                changed = true;
                break;
              }
            }
            if (!changed) return prev;
            const next = new Set(prev);
            for (const p of chunk) {
              if (found.has(p)) next.add(p);
              else next.delete(p);
            }
            return next;
          });
        },
        () => {
          if (epochRef.current !== epoch) return;
          failChunk(chunk);
        },
      );
    }
  }, [clearTimer, instanceId, projectCwd]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current === null) {
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null;
        flush();
      }, VERIFY_COALESCE_MS);
    }
  }, [flush]);

  const requestVerify = useCallback(
    (paths: readonly string[]) => {
      if (!projectCwd || paths.length === 0) return;
      let queued = false;
      for (const p of paths) {
        if (!p) continue;
        if (!knownCandidatesRef.current.has(p)) {
          if (knownCandidatesRef.current.size >= MAX_KNOWN_CANDIDATES) {
            const oldest = knownCandidatesRef.current.values().next().value;
            if (oldest !== undefined) knownCandidatesRef.current.delete(oldest);
          }
          knownCandidatesRef.current.add(p);
        }
        if (
          cacheRef.current.has(p) ||
          inFlightRef.current.has(p) ||
          pendingRef.current.has(p)
        ) {
          continue;
        }
        pendingRef.current.add(p);
        queued = true;
      }
      if (queued) scheduleFlush();
    },
    [projectCwd, scheduleFlush],
  );

  // Reset caches before child passive effects run whenever the owning project
  // or instance changes, so re-triggered child requestVerify calls start clean.
  useLayoutEffect(() => {
    const prev = prevOwnerRef.current;
    if (prev.projectCwd === projectCwd && prev.instanceId === instanceId) return;
    prevOwnerRef.current = { projectCwd, instanceId };
    prevRevisionRef.current = branchDiffRevision;
    prevAllowOutsideRef.current = allowOutside;
    epochRef.current += 1;
    clearTimer();
    cacheRef.current.clear();
    inFlightRef.current.clear();
    pendingRef.current.clear();
    knownCandidatesRef.current.clear();
    setExistingFiles(EMPTY_EXISTING_FILES);
  }, [allowOutside, branchDiffRevision, clearTimer, instanceId, projectCwd]);

  useLayoutEffect(() => {
    existingFilesRef.current = existingFiles;
  }, [existingFiles]);

  // Re-probe known candidates on branchDiffRevision bumps or outside-project opt-in
  // toggles without clearing existingFiles synchronously so still-existing links never flicker.
  useLayoutEffect(() => {
    if (
      prevRevisionRef.current === branchDiffRevision &&
      prevAllowOutsideRef.current === allowOutside
    ) {
      return;
    }
    prevRevisionRef.current = branchDiffRevision;
    prevAllowOutsideRef.current = allowOutside;
    epochRef.current += 1;
    clearTimer();
    cacheRef.current.clear();
    inFlightRef.current.clear();
    if (!projectCwd) return;
    for (const p of knownCandidatesRef.current) {
      pendingRef.current.add(p);
    }
    for (const p of existingFilesRef.current) {
      pendingRef.current.add(p);
    }
    if (pendingRef.current.size > 0) scheduleFlush();
  }, [allowOutside, branchDiffRevision, clearTimer, projectCwd, scheduleFlush]);

  useEffect(() => {
    return () => {
      epochRef.current += 1;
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

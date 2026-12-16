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
  collectSessionFiles,
  EMPTY_SESSION_FILE_INDEX,
  type FileLinkTarget,
  type LinkCandidate,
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
  const pendingRef = useRef<Map<string, LinkCandidate>>(new Map());
  const knownCandidatesRef = useRef<Map<string, LinkCandidate>>(new Map());
  const epochRef = useRef(0);
  const flushTimerRef = useRef<number | null>(null);
  const prevOwnerRef = useRef<{ projectCwd: string | undefined; instanceId: string | null }>({
    projectCwd,
    instanceId,
  });
  const prevRevisionRef = useRef<number>(branchDiffRevision);
  const prevAllowOutsideRef = useRef<boolean>(allowOutside);
  const prevItemsLengthRef = useRef<number>(items.length);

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
    const epoch = epochRef.current;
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

    const succeedChunk = (keys: readonly string[], found: ReadonlySet<string>) => {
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
    if (projectCandidates.length > 0) {
      if (!projectCwd || typeof host.checkProjectFiles !== "function") {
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
              if (epochRef.current !== epoch) return;
              succeedChunk(keys, new Set(existing));
            },
            () => {
              if (epochRef.current !== epoch) return;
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
              if (epochRef.current !== epoch) return;
              const found = new Set<string>();
              for (const value of existing) {
                if (isValidLocalRelativeName(value)) found.add(localUriForValue(value));
              }
              succeedChunk(keys, found);
            },
            () => {
              if (epochRef.current !== epoch) return;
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
    prevItemsLengthRef.current = items.length;
    epochRef.current += 1;
    clearTimer();
    cacheRef.current.clear();
    inFlightRef.current.clear();
    pendingRef.current.clear();
    knownCandidatesRef.current.clear();
    setExistingFiles(EMPTY_EXISTING_FILES);
  }, [allowOutside, branchDiffRevision, clearTimer, instanceId, items.length, projectCwd]);

  useLayoutEffect(() => {
    existingFilesRef.current = existingFiles;
  }, [existingFiles]);

  // Re-probe known candidates on branchDiffRevision bumps, outside-project
  // opt-in toggles, or newly settled transcript items without clearing
  // existingFiles synchronously so still-existing links never flicker.
  useLayoutEffect(() => {
    if (
      prevRevisionRef.current === branchDiffRevision &&
      prevAllowOutsideRef.current === allowOutside &&
      prevItemsLengthRef.current === items.length
    ) {
      return;
    }
    prevRevisionRef.current = branchDiffRevision;
    prevAllowOutsideRef.current = allowOutside;
    prevItemsLengthRef.current = items.length;
    epochRef.current += 1;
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
  }, [allowOutside, branchDiffRevision, clearTimer, items.length, scheduleFlush]);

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

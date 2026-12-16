import { createContext, useContext } from "react";
import type { FileLinkTarget, LinkCandidate, SessionFileIndex } from "../lib/file-links";

export interface MarkdownFileLinkContextValue {
  /** Session working directory (or worktree/chat cwd) for normalizing paths. */
  projectCwd: string | undefined;
  /** Index of files read or modified by tool calls in this session. */
  sessionFiles: SessionFileIndex;
  /** Canonical keys verified to exist as confined regular files on the owning host. */
  existingFiles?: ReadonlySet<string>;
  /** Enqueues unindexed scoped candidates for coalesced host verification. */
  requestVerify?: (candidates: readonly LinkCandidate[]) => void;
  /** Opens the target file (and optional line/range) in the tab's Editor pane. */
  openFile(target: FileLinkTarget): void;
}

export const MarkdownFileLinkContext = createContext<MarkdownFileLinkContextValue | null>(null);

export function useMarkdownFileLink(): MarkdownFileLinkContextValue | null {
  return useContext(MarkdownFileLinkContext);
}

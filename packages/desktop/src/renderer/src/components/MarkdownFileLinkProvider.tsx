import { useCallback, useMemo, type ReactNode } from "react";
import { collectSessionFiles, type FileLinkTarget } from "../lib/file-links";
import { findRecord, sessionCwd, useStore } from "../store";
import {
  MarkdownFileLinkContext,
  type MarkdownFileLinkContextValue,
} from "./MarkdownFileLinkContext";

const NO_ITEMS: never[] = [];

/**
 * Provides session-scoped file link resolution and editor-pane opening for
 * every Markdown transcript surface and tool card inside one rpc-ui tab (#1436).
 */
export function MarkdownFileLinkProvider({
  tabId,
  children,
}: {
  tabId: string;
  children: ReactNode;
}) {
  const items = useStore((s) => s.rpc[tabId]?.items ?? NO_ITEMS);
  const projectCwd = useStore((s) => sessionCwd(findRecord(s.state, tabId)));
  const sessionFiles = useMemo(
    () => collectSessionFiles(items, projectCwd),
    [items, projectCwd],
  );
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
    () => ({ projectCwd, sessionFiles, openFile }),
    [projectCwd, sessionFiles, openFile],
  );

  return (
    <MarkdownFileLinkContext.Provider value={value}>
      {children}
    </MarkdownFileLinkContext.Provider>
  );
}

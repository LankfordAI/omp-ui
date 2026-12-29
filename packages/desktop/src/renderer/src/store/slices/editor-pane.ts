// Editor pane domain (#1437): per-tab posture and open-file tab strip for the
// built-in CodeMirror 6 editor pane. Shares the tab's split slot with
// BrowserPane, DevicePane, and DiffPane so opening one closes the others cleanly.
import { isCompactShell } from "../../lib/responsive";
import type { GetState, SetState } from "./shared";
import type {
  EditorFileEntry,
  EditorLineSelection,
  EditorPaneOpenOptions,
  EditorPaneView,
  UiStore,
} from "../types";

export type EditorPaneSlice = Pick<
  UiStore,
  | "openEditorPane"
  | "closeEditorPane"
  | "toggleEditorPane"
  | "setEditorPaneFullscreen"
  | "selectEditorFile"
  | "closeEditorFile"
  | "renameEditorFileKey"
>;

/** A tab that has never opened its editor pane: closed, with no open files. */
export function freshEditorPaneView(): EditorPaneView {
  return {
    open: false,
    fullscreen: false,
    openFiles: [],
    activePath: null,
    jumpNonce: 0,
  };
}

function normalizeSelection(line?: number, endLine?: number): EditorLineSelection | null {
  if (line === undefined || !Number.isFinite(line) || line < 1) return null;
  const start = Math.floor(line);
  if (endLine !== undefined && Number.isFinite(endLine) && endLine >= start) {
    return { line: start, endLine: Math.floor(endLine) };
  }
  return { line: start };
}

export function createEditorPaneSlice(set: SetState, get: GetState): EditorPaneSlice {
  const patchPane = (tabId: string, patch: Partial<EditorPaneView>): void => {
    set((s) => {
      const tab = s.rpc[tabId];
      if (!tab) return s;
      return {
        rpc: { ...s.rpc, [tabId]: { ...tab, editorPane: { ...tab.editorPane, ...patch } } },
      };
    });
  };

  const openEditorPane = (tabId: string, opts?: EditorPaneOpenOptions): void => {
    const tab = get().rpc[tabId];
    if (tab === undefined) return;
    get().hideCanvas(tabId);
    if (tab.browserPane.open) get().closeBrowserPane(tabId);
    if (tab.devicePane.open) get().closeDevicePane(tabId);
    if (tab.diffPane.open) get().closeDiffPane(tabId);

    const current = tab.editorPane;
    const targetPath = opts?.path?.trim();
    if (targetPath) {
      const selection = normalizeSelection(opts?.line, opts?.endLine);
      const exists = current.openFiles.some((entry) => entry.path === targetPath);
      const nextFiles: EditorFileEntry[] = exists
        ? current.openFiles.map((entry) =>
            entry.path === targetPath ? { ...entry, selection } : entry,
          )
        : [...current.openFiles, { path: targetPath, selection }];
      patchPane(tabId, {
        open: true,
        openFiles: nextFiles,
        activePath: targetPath,
        jumpNonce: current.jumpNonce + 1,
      });
    } else {
      patchPane(tabId, { open: true });
    }
    if (isCompactShell()) get().showCompactSurface("editor-pane");
  };

  const closeEditorPane = (tabId: string): void => {
    patchPane(tabId, { open: false, fullscreen: false });
    if (isCompactShell() && get().compactSurface === "editor-pane") {
      get().closeCompactSurface();
    }
  };

  return {
    openEditorPane,
    closeEditorPane,
    toggleEditorPane(tabId, opts) {
      const canvasLayout = get().canvasByTab[tabId]?.layout;
      if (canvasLayout !== undefined && canvasLayout !== "hidden") {
        get().hideCanvas(tabId);
        if (!get().rpc[tabId]?.editorPane.open) openEditorPane(tabId, opts);
        return;
      }
      if (get().rpc[tabId]?.editorPane.open) closeEditorPane(tabId);
      else openEditorPane(tabId, opts);
    },
    setEditorPaneFullscreen(tabId, on) {
      patchPane(tabId, { fullscreen: on });
    },
    selectEditorFile(tabId, path) {
      const current = get().rpc[tabId]?.editorPane;
      if (current === undefined) return;
      if (!current.openFiles.some((entry) => entry.path === path)) return;
      patchPane(tabId, { activePath: path });
    },
    closeEditorFile(tabId, path) {
      const current = get().rpc[tabId]?.editorPane;
      if (current === undefined) return;
      const idx = current.openFiles.findIndex((entry) => entry.path === path);
      if (idx === -1) return;
      const nextFiles = current.openFiles.filter((entry) => entry.path !== path);
      let nextActive = current.activePath;
      if (current.activePath === path) {
        nextActive = nextFiles[idx]?.path ?? nextFiles[idx - 1]?.path ?? null;
      }
      patchPane(tabId, {
        openFiles: nextFiles,
        activePath: nextActive,
      });
    },
    renameEditorFileKey(tabId, fromPath, toPath) {
      if (!toPath || fromPath === toPath) return;
      const current = get().rpc[tabId]?.editorPane;
      if (current === undefined) return;
      const source = current.openFiles.find((entry) => entry.path === fromPath);
      if (source === undefined) return;
      const duplicate = current.openFiles.some((entry) => entry.path === toPath);
      const nextFiles = duplicate
        ? current.openFiles
            .filter((entry) => entry.path !== fromPath)
            .map((entry) =>
              entry.path === toPath
                ? { ...entry, selection: source.selection ?? entry.selection }
                : entry,
            )
        : current.openFiles.map((entry) =>
            entry.path === fromPath ? { ...entry, path: toPath } : entry,
          );
      patchPane(tabId, {
        openFiles: nextFiles,
        activePath: current.activePath === fromPath ? toPath : current.activePath,
      });
    },
  };
}

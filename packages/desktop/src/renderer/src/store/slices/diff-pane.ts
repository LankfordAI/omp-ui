// Diff pane domain (#1430): per-tab posture for the Antigravity-style split
// diff review pane. Shares the tab's split slot with BrowserPane and DevicePane
// so opening one closes the others cleanly.
import { isCompactShell } from "../../lib/responsive";
import type { GetState, SetState } from "./shared";
import type { DiffPaneOpenOptions, DiffPaneScope, DiffPaneView, UiStore } from "../types";

export type DiffPaneSlice = Pick<
  UiStore,
  | "openDiffPane"
  | "closeDiffPane"
  | "toggleDiffPane"
  | "setDiffPaneFullscreen"
  | "setDiffPaneScope"
  | "selectDiffPaneFile"
  | "toggleDiffPaneViewed"
>;

/** A tab that has never opened its diff pane: closed, defaulted to branch or turn on open. */
export function freshDiffPaneView(): DiffPaneView {
  return {
    open: false,
    fullscreen: false,
    scope: "branch",
    anchorId: null,
    selectedPath: null,
    focusNonce: 0,
    viewedPaths: [],
  };
}

export function createDiffPaneSlice(set: SetState, get: GetState): DiffPaneSlice {
  const patchPane = (tabId: string, patch: Partial<DiffPaneView>): void => {
    set((s) => {
      const tab = s.rpc[tabId];
      if (!tab) return s;
      return {
        rpc: { ...s.rpc, [tabId]: { ...tab, diffPane: { ...tab.diffPane, ...patch } } },
      };
    });
  };

  const openDiffPane = (tabId: string, opts?: DiffPaneOpenOptions): void => {
    const tab = get().rpc[tabId];
    if (tab === undefined) return;
    get().hideCanvas(tabId);
    if (tab.browserPane.open) get().closeBrowserPane(tabId);
    if (tab.devicePane.open) get().closeDevicePane(tabId);
    if (tab.editorPane.open) get().closeEditorPane(tabId);
    const current = tab.diffPane;
    const nextScope: DiffPaneScope = opts?.scope ?? current.scope;
    const nextAnchor = opts?.anchorId !== undefined ? opts.anchorId : current.anchorId;
    const nextSelected = opts?.selectedPath !== undefined ? opts.selectedPath : current.selectedPath;
    patchPane(tabId, {
      open: true,
      scope: nextScope,
      anchorId: nextAnchor,
      selectedPath: nextSelected,
      focusNonce: current.focusNonce + 1,
    });
    if (isCompactShell()) get().showCompactSurface("diff-pane");
  };

  const closeDiffPane = (tabId: string): void => {
    patchPane(tabId, { open: false, fullscreen: false });
    if (isCompactShell() && get().compactSurface === "diff-pane") {
      get().closeCompactSurface();
    }
  };

  return {
    openDiffPane,
    closeDiffPane,
    toggleDiffPane(tabId, opts) {
      const canvasLayout = get().canvasByTab[tabId]?.layout;
      if (canvasLayout !== undefined && canvasLayout !== "hidden") {
        get().hideCanvas(tabId);
        if (!get().rpc[tabId]?.diffPane.open) openDiffPane(tabId, opts);
        return;
      }
      if (get().rpc[tabId]?.diffPane.open) closeDiffPane(tabId);
      else openDiffPane(tabId, opts);
    },
    setDiffPaneFullscreen(tabId, on) {
      patchPane(tabId, { fullscreen: on });
    },
    setDiffPaneScope(tabId, scope, anchorId) {
      const current = get().rpc[tabId]?.diffPane;
      if (current === undefined) return;
      patchPane(tabId, {
        scope,
        ...(anchorId !== undefined ? { anchorId } : {}),
        selectedPath: null,
        focusNonce: current.focusNonce + 1,
      });
    },
    selectDiffPaneFile(tabId, path) {
      const current = get().rpc[tabId]?.diffPane;
      if (current === undefined) return;
      patchPane(tabId, {
        selectedPath: path,
        focusNonce: current.focusNonce + 1,
      });
    },
    toggleDiffPaneViewed(tabId, path) {
      const current = get().rpc[tabId]?.diffPane;
      if (current === undefined) return;
      const exists = current.viewedPaths.includes(path);
      patchPane(tabId, {
        viewedPaths: exists
          ? current.viewedPaths.filter((p) => p !== path)
          : [...current.viewedPaths, path],
      });
    },
  };
}

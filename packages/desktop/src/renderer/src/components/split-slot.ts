import {
  canvasPaneDefaultWidth,
  resolveDesktopPanelWidths,
  type DesktopPanelWidths,
  type SplitKind,
  type SplitSlot,
} from "../lib/panel-layout";
import { useCompactShell, useViewportWidth } from "../lib/responsive";
import { useStore } from "../store";

/**
 * The pane taking a tab's split column right now — the one fact the shared
 * width budget needs. A fullscreen pane owns the transcript column instead,
 * and the compact shell has no columns at all. The width is the matching
 * store preference.
 */
export function useSplitSlot(tabId: string | null): SplitSlot | null {
  const compact = useCompactShell();
  const kind = useStore((s): SplitKind | null => {
    const canvasLayout = tabId === null ? undefined : s.canvasByTab[tabId]?.layout;
    if (canvasLayout === "beside") return "canvasPane";
    if (canvasLayout === "focus") return null;
    const rpc = tabId === null ? undefined : s.rpc[tabId];
    const browser = rpc?.browserPane;
    if (browser?.open === true) return browser.fullscreen ? null : "browserPane";
    const device = rpc?.devicePane;
    if (device?.open === true) return device.fullscreen ? null : "devicePane";
    const diff = rpc?.diffPane;
    if (diff?.open === true) return diff.fullscreen ? null : "diffPane";
    const editor = rpc?.editorPane;
    if (editor?.open === true) return editor.fullscreen ? null : "editorPane";
    return null;
  });
  const browserPaneWidth = useStore((s) => s.browserPaneWidth);
  const devicePaneWidth = useStore((s) => s.devicePaneWidth);
  const diffPaneWidth = useStore((s) => s.diffPaneWidth);
  const editorPaneWidth = useStore((s) => s.editorPaneWidth);
  const canvasPaneWidth = useStore((s) => s.canvasPaneWidth);
  const viewportWidth = useViewportWidth();
  if (compact || kind === null) return null;
  const width =
    kind === "canvasPane"
      ? (canvasPaneWidth ?? canvasPaneDefaultWidth(viewportWidth))
      : kind === "browserPane"
        ? browserPaneWidth
        : kind === "devicePane"
          ? devicePaneWidth
          : kind === "diffPane"
            ? diffPaneWidth
            : editorPaneWidth;
  return { kind, width };
}

/** The desktop width budget with this tab's split pane counted in. */
export function useDesktopPanelWidths(tabId: string): DesktopPanelWidths {
  const viewportWidth = useViewportWidth();
  const sidebarWidth = useStore((s) => s.sidebarWidth);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const split = useSplitSlot(tabId);
  return resolveDesktopPanelWidths({
    viewportWidth,
    sidebarWidth,
    sidebarCollapsed,
    split,
  });
}

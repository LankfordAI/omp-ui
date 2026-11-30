import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import {
  EDITOR_PANE_DEFAULT_WIDTH,
  EDITOR_PANE_MIN_WIDTH,
} from "../../lib/panel-layout";
import { useStore } from "../../store";
import { ResizeHandle } from "../ui";
import { useDesktopPanelWidths } from "../split-slot";
import { EditorPane } from "./EditorPane";

/** The desktop split: the built-in editor pane as a resizable column between the transcript and the inspector rail (#1437). */
export function EditorPaneSplit({ tabId }: { tabId: string }) {
  const resolved = useDesktopPanelWidths(tabId);
  const editorPaneWidth = useStore((s) => s.editorPaneWidth);
  const setEditorPaneWidth = useStore((s) => s.setEditorPaneWidth);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    setPreviewWidth(null);
  }, [editorPaneWidth]);

  const displayedWidth = previewWidth ?? resolved.splitWidth;

  return (
    <aside
      className={cn(
        "relative flex shrink-0 flex-col border-l border-line",
        !resizing && "transition-[width] duration-200 ease-out-quint",
      )}
      style={{ width: displayedWidth }}
    >
      <ResizeHandle
        label="Resize editor pane"
        edge="left"
        value={displayedWidth}
        min={EDITOR_PANE_MIN_WIDTH}
        max={resolved.splitAllowedMax}
        defaultValue={EDITOR_PANE_DEFAULT_WIDTH}
        onPreview={setPreviewWidth}
        onCommit={(width) => {
          setEditorPaneWidth(width);
          setPreviewWidth(null);
        }}
        onDraggingChange={setResizing}
      />
      <EditorPane tabId={tabId} posture="split" />
    </aside>
  );
}

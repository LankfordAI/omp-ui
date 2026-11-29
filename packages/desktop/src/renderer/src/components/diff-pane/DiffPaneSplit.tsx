import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import {
  DIFF_PANE_DEFAULT_WIDTH,
  DIFF_PANE_MIN_WIDTH,
} from "../../lib/panel-layout";
import { useStore } from "../../store";
import { ResizeHandle } from "../ui";
import { useDesktopPanelWidths } from "../split-slot";
import { DiffPane } from "./DiffPane";

/** The desktop split: the diff review pane as a resizable column between the transcript and the inspector rail (#1430). */
export function DiffPaneSplit({ tabId }: { tabId: string }) {
  const resolved = useDesktopPanelWidths(tabId);
  const diffPaneWidth = useStore((s) => s.diffPaneWidth);
  const setDiffPaneWidth = useStore((s) => s.setDiffPaneWidth);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    setPreviewWidth(null);
  }, [diffPaneWidth]);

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
        label="resize diff pane"
        edge="left"
        value={displayedWidth}
        min={DIFF_PANE_MIN_WIDTH}
        max={resolved.splitAllowedMax}
        defaultValue={DIFF_PANE_DEFAULT_WIDTH}
        onPreview={setPreviewWidth}
        onCommit={(width) => {
          setDiffPaneWidth(width);
          setPreviewWidth(null);
        }}
        onDraggingChange={setResizing}
      />
      <DiffPane tabId={tabId} posture="split" />
    </aside>
  );
}

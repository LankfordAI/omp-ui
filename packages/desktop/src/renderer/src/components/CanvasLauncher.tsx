import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import type { CanvasRef } from "../store/slices/shared-sketches";
import { agentAccessLabel } from "./AgentAccessControl";
import { CanvasSwitcher, sharedSheetDisplayName } from "./CanvasSwitcher";
import { Button, Sheet } from "./ui";

export interface CanvasLauncherProps {
  tabId: string;
  compact?: boolean;
  isGuest?: boolean;
  onBeforeOpen?: () => void;
}

export function CanvasLauncher({
  tabId,
  compact = false,
  isGuest = false,
  onBeforeOpen,
}: CanvasLauncherProps) {
  const layout = useStore((s) => s.canvasByTab[tabId]?.layout ?? "hidden");
  const isOpen = layout !== "hidden";
  const activities = useStore((s) => s.sharedSketchActivityByTab[tabId]);
  const sharedSheets = useStore((s) => s.sharedSketchesByTab[tabId]);
  const openCanvas = useStore((s) => s.openCanvas);
  const hideCanvas = useStore((s) => s.hideCanvas);
  const soloAccess = useStore((s) => s.soloSketchAccessByTab[tabId]);
  const soloReveal = useStore((s) => s.soloSketchRevealByTab[tabId]);
  const dismissSoloSketchReveal = useStore((s) => s.dismissSoloSketchReveal);
  const sharedAccess = useStore((s) => s.sharedSketchAgentAccessByTab[tabId]);
  const sharedReveal = useStore((s) => s.sharedSketchRevealByTab[tabId]);
  const dismissSharedSketchReveal = useStore((s) => s.dismissSharedSketchReveal);
  // Only one scope can be on at a time.
  const accessLabel = agentAccessLabel(sharedAccess) ?? (isGuest ? null : agentAccessLabel(soloAccess));
  const reveal: CanvasRef | null = sharedReveal
    ? { kind: "shared", id: sharedReveal.sketchId }
    : soloReveal && !isGuest
      ? { kind: "solo", id: soloReveal.sketchId }
      : null;

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!switcherOpen || compact) return;
    const onDown = (ev: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setSwitcherOpen(false);
        chevronRef.current?.focus();
      }
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setSwitcherOpen(false);
        chevronRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [switcherOpen, compact]);

  const topActivity = activities?.[0];
  const topActivitySheet = topActivity
    ? sharedSheets?.find((s) => s.sketchId === topActivity.sketchId)
    : undefined;
  const activityLabel =
    topActivity && topActivitySheet
      ? `${topActivity.authorName} is ${topActivity.drawing ? "drawing on" : "pointing at"} ${sharedSheetDisplayName(topActivitySheet)}${
          (activities?.length ?? 0) > 1 ? ` +${activities!.length - 1}` : ""
        }`
      : null;

  const handleMainClick = (): void => {
    if (isOpen) {
      hideCanvas(tabId);
      return;
    }
    onBeforeOpen?.();
    openCanvas(tabId);
  };

  const sharedCount = sharedSheets?.length ?? 0;

  return (
    <div ref={containerRef} className="relative flex shrink-0 items-center gap-1 [app-region:no-drag]">
      {!compact && reveal && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            onBeforeOpen?.();
            if (reveal.kind === "shared") dismissSharedSketchReveal(tabId);
            else dismissSoloSketchReveal(tabId);
            openCanvas(tabId, reveal);
          }}
          title={`Agent requested to open a ${reveal.kind === "shared" ? "shared" : "You + agent"} canvas`}
          className="max-w-44 truncate text-signal"
        >
          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-signal" aria-hidden="true" />
          <span className="truncate">Open agent canvas</span>
        </Button>
      )}
      {!compact && activityLabel && topActivity && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            onBeforeOpen?.();
            openCanvas(tabId, { kind: "shared", id: topActivity.sketchId });
          }}
          title={activityLabel}
          className="max-w-48 truncate text-signal"
        >
          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-signal" aria-hidden="true" />
          <span className="truncate">{activityLabel}</span>
        </Button>
      )}
      <div className="flex shrink-0 items-center rounded border border-line/60 bg-surface/60">
        <Button
          size="xs"
          variant="ghost"
          selected={isOpen}
          onClick={handleMainClick}
          aria-label="Canvas"
          title={isOpen ? "Hide canvas" : "Open canvas"}
          className="rounded-r-none border-0"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" strokeLinejoin="round" />
          </svg>
          {!compact && <span>Canvas</span>}
          {!compact && accessLabel !== null && (
            <span className="ml-0.5 rounded bg-signal/15 px-1 text-[10px] font-medium text-signal">
              {accessLabel}
            </span>
          )}
          {isGuest && sharedCount > 0 && (
            <span className="ml-0.5 rounded bg-signal/15 px-1 text-[10px] font-medium text-signal">
              {sharedCount}
            </span>
          )}
        </Button>
        <button
          ref={chevronRef}
          type="button"
          aria-label="Canvas switcher"
          aria-expanded={switcherOpen}
          aria-haspopup="dialog"
          title="Switch or create canvas"
          onClick={() => setSwitcherOpen((v) => !v)}
          className="flex h-6 items-center justify-center rounded-r border-l border-line/60 px-1 text-ink-mid hover:bg-raised hover:text-ink disabled:opacity-40"
        >
          <span aria-hidden="true" className="text-[10px]">
            ▾
          </span>
        </button>
      </div>

      {switcherOpen && !compact && (
        <div className="absolute right-0 top-full z-40 mt-1.5 rounded-lg border border-line bg-surface p-3 shadow-xl">
          <CanvasSwitcher
            tabId={tabId}
            isGuest={isGuest}
            onClose={() => {
              setSwitcherOpen(false);
              chevronRef.current?.focus();
            }}
            onSelected={() => {
              onBeforeOpen?.();
              setSwitcherOpen(false);
            }}
          />
        </div>
      )}

      {compact && (
        <Sheet
          open={switcherOpen}
          placement="bottom"
          label="Canvases"
          onClose={() => {
            setSwitcherOpen(false);
            chevronRef.current?.focus();
          }}
        >
          <CanvasSwitcher
            tabId={tabId}
            isGuest={isGuest}
            onClose={() => {
              setSwitcherOpen(false);
              chevronRef.current?.focus();
            }}
            onSelected={() => {
              onBeforeOpen?.();
              setSwitcherOpen(false);
            }}
          />
        </Sheet>
      )}
    </div>
  );
}

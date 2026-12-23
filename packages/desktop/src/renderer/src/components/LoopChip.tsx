import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LoopState } from "@omp-ui/core/loop";
import { cn } from "../lib/cn";
function formatLoopDuration(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}
import { useDismissal } from "../lib/use-dismissal";
import { startVisibleInterval } from "../lib/visible-interval";
import { useStore } from "../store";
import { Button, Chip, Dot, Panel, tipProps, type Tone } from "./ui";

const PANEL_WIDTH_PX = 288;
const EDGE_GAP_PX = 8;

/**
 * One session's `/loop` indicator (omp 19.8.7, issue #1872). Mirrors GoalChip
 * with a portaled popover showing loop status, remaining iterations or live
 * countdown, `--while`/`--until` condition command, and Pause / End loop controls.
 */
export function LoopChip({
  state,
  tabId,
  className,
}: {
  state: LoopState;
  tabId: string;
  className?: string;
}) {
  const runSlashCommand = useStore((s) => s.runSlashCommand);
  const abortAgent = useStore((s) => s.abortAgent);
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const hasDuration = state.limit?.kind === "duration";
  useEffect(() => {
    if (!hasDuration) return;
    return startVisibleInterval(() => setTick((n) => n + 1), 1000);
  }, [hasDuration]);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const maxLeft = window.innerWidth - PANEL_WIDTH_PX - EDGE_GAP_PX;
      setPos({ top: rect.bottom + 6, left: Math.max(EDGE_GAP_PX, Math.min(rect.left, maxLeft)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  const close = () => setOpen(false);
  useDismissal({ open, refs: [anchor, panelRef], onClose: close, onEscape: close });

  const now = Date.now();
  const tone: Tone =
    state.state === "running" ? "signal" : state.state === "waiting" ? "iris" : "copper";
  const baseLabel =
    state.state === "running"
      ? "loop"
      : state.state === "waiting"
        ? "loop waiting"
        : "loop paused";

  let budgetTail = "";
  let budgetDetail: string | null = null;
  if (state.limit?.kind === "iterations") {
    budgetTail = `${state.limit.remaining}/${state.limit.initial} left`;
    budgetDetail = `${state.limit.remaining} of ${state.limit.initial} iterations remaining`;
  } else if (state.limit?.kind === "duration") {
    const leftMs = Math.max(0, state.limit.deadlineMs - now);
    const leftStr = formatLoopDuration(leftMs);
    budgetTail = `${leftStr} left`;
    budgetDetail = `${leftStr} remaining`;
  } else if (state.condition !== undefined) {
    budgetTail = state.condition.until ? "until" : "while";
  }

  const chipText = budgetTail !== "" ? `${baseLabel} · ${budgetTail}` : baseLabel;
  const title =
    budgetDetail !== null
      ? `${baseLabel} — ${budgetDetail}`
      : state.condition !== undefined
        ? `${baseLabel} (${state.condition.until ? "--until" : "--while"} ${state.condition.command})`
        : baseLabel;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        {...tipProps(`${title}. Loop controls`)}
        aria-label={title}
        aria-expanded={open}
        className={cn("shrink-0 rounded border border-transparent", className)}
      >
        <Chip tone={tone} className="gap-1.5">
          <Dot tone={tone} pulse={state.state === "running"} />
          <span>{chipText}</span>
        </Chip>
      </button>
      {open &&
        pos !== null &&
        createPortal(
          <div
            ref={panelRef}
            style={{ top: pos.top, left: pos.left, width: PANEL_WIDTH_PX }}
            className="fixed z-50"
          >
            <Panel className="flex flex-col gap-2.5 p-3 text-xs shadow-lg">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">{baseLabel}</span>
                <Chip tone={tone}>{state.state}</Chip>
              </div>
              {budgetDetail !== null && <p className="text-ink-dim">{budgetDetail}</p>}
              {state.condition !== undefined && (
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] text-ink-faint">
                    {state.condition.until ? "Until command succeeds" : "While command succeeds"}
                  </span>
                  <pre className="overflow-x-auto rounded bg-sunken px-2 py-1 font-mono text-[11px] text-ink-mid">
                    {state.condition.command}
                  </pre>
                </div>
              )}
              <div className="flex items-center justify-end gap-2 pt-1">
                {state.state === "running" && (
                  <Button
                    size="xs"
                    title="Abort the current turn and pause the loop"
                    onClick={() => {
                      void abortAgent(tabId);
                      close();
                    }}
                  >
                    Abort &amp; pause
                  </Button>
                )}
                <Button
                  size="xs"
                  tone="rose"
                  onClick={() => {
                    void runSlashCommand(tabId, "/loop off");
                    close();
                  }}
                >
                  End loop
                </Button>
              </div>
            </Panel>
          </div>,
          document.body,
        )}
    </>
  );
}

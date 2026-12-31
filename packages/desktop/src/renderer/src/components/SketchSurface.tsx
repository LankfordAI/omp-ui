import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import type { SketchPointer } from "@omp-ui/core/native-share-sketches";
import type { SoloSketchRegion } from "@omp-ui/core/solo-sketch";
import {
  applySketchOp,
  BLANK_SKETCH,
  nextSketchZ,
  SKETCH_COLORS,
  SKETCH_LINE_HEIGHT,
  SKETCH_TEXT,
  sketchUnit,
  type SketchBody,
  type SketchColor,
  type SketchDoc,
  type SketchItem,
  type SketchOp,
  type SketchWidth,
} from "@omp-ui/core/sketch";
import { cn } from "../lib/cn";
import { formatHotkey, matchesHotkey } from "../lib/hotkeys";
import { randomId } from "../lib/random-id";
import {
  paintSketch,
  paintSketchItems,
  placeSketchText,
  SKETCH_PAPER_BACKGROUND,
  sketchFont,
  sketchPalette,
} from "../lib/sketch-paint";
import {
  extendGesture,
  gestureBody,
  sketchPointAt,
  startGesture,
  type SketchGesture,
  type SketchPoint,
  type SketchTool,
} from "../lib/sketch-pointer";
import { Button, ChoiceCapsule, IconButton, type ChoiceCapsuleOption } from "./ui";

/** 8K UHD: the most pixels one on-screen canvas may hold. */
const MAX_CANVAS_PIXELS = 33_177_600;
/** Small crops open enlarged, up to this scale. */
const MAX_FIT_SCALE = 4;
const MAX_TEXT_LENGTH = 500;
const NOTHING_ERASED: readonly string[] = [];
const NOBODY: readonly SketchPointer[] = [];

type SurfaceTool = SketchTool | "move";

const TOOLS: readonly { value: SketchTool; label: string; key: string }[] = [
  { value: "pen", label: "Pen", key: "p" },
  { value: "arrow", label: "Arrow", key: "a" },
  { value: "box", label: "Box", key: "b" },
  { value: "text", label: "Text", key: "t" },
  { value: "eraser", label: "Eraser", key: "e" },
];
const FIT_TOOLS: readonly ChoiceCapsuleOption<SurfaceTool>[] = TOOLS.map(({ value, label, key }) => ({
  value,
  label,
  title: `${label} (${formatHotkey(key)})`,
}));
const ACTUAL_TOOLS: readonly ChoiceCapsuleOption<SurfaceTool>[] = [
  ...FIT_TOOLS,
  { value: "move", label: "Move", title: "Scroll by touch without drawing" },
];
const WIDTHS: readonly ChoiceCapsuleOption<SketchWidth>[] = [
  { value: "thin", label: "Thin" },
  { value: "medium", label: "Medium" },
  { value: "thick", label: "Thick" },
];
const COLOR_LABEL: Record<SketchColor, string> = {
  ink: "Black",
  white: "White",
  red: "Red",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
};

interface OpenText extends SketchPoint {
  readonly color: SketchColor;
  readonly width: SketchWidth;
  readonly value: string;
}

export interface SketchSurfaceHandle {
  /** Keeps the open text and the unfinished mark. */
  finish(): void;
  /** Keeps the open text, or drops the unfinished mark. False when there was neither. */
  cancel(): boolean;
  focus(): void;
  /** Currently visible document region in document pixels, or null if unmounted/hidden. */
  visibleRegion(): SoloSketchRegion | null;
}

export interface SketchSurfaceProps {
  ref: Ref<SketchSurfaceHandle>;
  /** Null shows `placeholder` instead of the sheet. */
  doc: SketchDoc | null;
  /** The drawing right now. One event can commit twice, before `doc` renders again. */
  current: () => SketchDoc | null;
  image: HTMLImageElement | null;
  /** No picture under the marks, or none will come. */
  blank: boolean;
  /** Shows the sheet at its own size, scrolling, instead of fitted. */
  actual: boolean;
  /** False hides the tools and ignores drawing. */
  tools: boolean;
  disabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  placeholder: ReactNode;
  header: ReactNode;
  footer: ReactNode;
  onEdit: (change: SketchOp | "undo" | "redo") => void;
  /** Whether the open text box holds something to keep. */
  onTyping?: (hasText: boolean) => void;
  /** Mod+Enter. */
  onSubmit?: () => void;
  /** Other people's pointers and unfinished marks. */
  others?: readonly SketchPointer[];
  /** Local agent preview cursor during short delta replay. */
  agentPreview?: { readonly x: number; readonly y: number; readonly label?: string } | null;
  /** This person's pointer and unfinished mark. Null when the pointer leaves. */
  onLive?: (at: SketchPoint | null, mark: SketchItem | null) => void;
  /** A pen stroke this long continues as a new mark. */
  maxPoints?: number;
}

function usePixelRatio(): number {
  const [ratio, setRatio] = useState(window.devicePixelRatio);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const onChange = (): void => setRatio(window.devicePixelRatio);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [ratio]);
  return ratio;
}

/** The text box in view pixels, laid out by the same rules the committed mark will follow. */
function textFrame(ctx: CanvasRenderingContext2D, size: Pick<SketchDoc, "width" | "height">, scale: number, text: OpenText) {
  const em = SKETCH_TEXT[text.width] * sketchUnit(size);
  const placed = placeSketchText(ctx, size, text.width, text, text.value);
  const lines = placed.text.split("\n");
  ctx.save();
  ctx.font = sketchFont(size, text.width);
  // One spare em keeps the caret and the next letter on the line.
  const width = Math.min(size.width, Math.max(...lines.map((line) => ctx.measureText(line).width)) + em);
  // Canvas "top" and a CSS line box put the baseline at different heights.
  // Shift by the difference, or the text would jump when it is committed.
  ctx.textBaseline = "top";
  const aboveTop = ctx.measureText("x").fontBoundingBoxAscent;
  ctx.textBaseline = "alphabetic";
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText("x");
  ctx.restore();
  const shift = ascent - aboveTop - (em * SKETCH_LINE_HEIGHT + ascent - descent) / 2;
  return {
    left: Math.min(placed.x, size.width - width) * scale,
    top: (placed.y + shift) * scale,
    width: width * scale,
    height: lines.length * em * SKETCH_LINE_HEIGHT * scale,
  };
}

/**
 * The sheet with its tools and keys, used by the one-person editor and the
 * shared pane. The owner holds the drawing. It must not import the store,
 * because ImageViewer.test.tsx loads it before the backend is stubbed.
 */
export function SketchSurface({
  ref,
  doc,
  current,
  image,
  blank,
  actual,
  tools,
  disabled,
  canUndo,
  canRedo,
  placeholder,
  header,
  footer,
  onEdit,
  onTyping,
  onSubmit,
  others = NOBODY,
  agentPreview = null,
  onLive,
  maxPoints = Infinity,
}: SketchSurfaceProps): ReactNode {
  const [chosenTool, setTool] = useState<SurfaceTool>("pen");
  const tool = chosenTool === "move" && !actual ? "pen" : chosenTool;
  // The shared pane learns only after mounting whether there is a picture.
  const [chosenColor, setColor] = useState<SketchColor | null>(null);
  const color = chosenColor ?? (blank ? "ink" : "red");
  const [width, setWidth] = useState<SketchWidth>("medium");
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [erased, setErased] = useState(NOTHING_ERASED);
  const [openText, setOpenText] = useState<OpenText | null>(null);
  const [fontLoads, setFontLoads] = useState(0);
  const ratio = usePixelRatio();

  // Several steps can run inside one event (blur, then click, then finish), so
  // whatever they hand each other lives in refs. State only mirrors it for paint.
  const typing = useRef<OpenText | null>(null);
  const gesture = useRef<SketchGesture | null>(null);
  /** The finished mark keeps the id its live copy had, so it replaces that copy on other screens. */
  const markId = useRef("");
  const frame = useRef(0);

  const surface = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const sheetCanvas = useRef<HTMLCanvasElement>(null);
  const markCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    [],
  );

  // clientWidth, not a client rect: the dialog opens with a scale animation.
  useLayoutEffect(() => {
    const element = area.current!;
    const measure = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setAvailable((now) => (now.width === next.width && now.height === next.height ? now : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [actual]);

  const shown = useMemo(() => (doc === null ? null : applySketchOp(doc, { type: "remove", ids: erased })), [doc, erased]);

  const size = doc ?? BLANK_SKETCH;
  const scale =
    actual || available.width === 0 || available.height === 0
      ? 1
      : Math.min(available.width / size.width, available.height / size.height, MAX_FIT_SCALE);
  const viewWidth = size.width * scale;
  const viewHeight = size.height * scale;
  const density = Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / (viewWidth * viewHeight)));
  const pixelWidth = Math.max(1, Math.floor(viewWidth * density));
  const pixelHeight = Math.max(1, Math.floor(viewHeight * density));

  const unfinished = (): SketchItem | null => {
    const now = gesture.current;
    const body = now === null ? null : gestureBody(now);
    return now === null || body === null ? null : { ...body, id: markId.current, z: 0, color: now.color, width: now.width };
  };

  const paintMarks = (): void => {
    const canvas = markCanvas.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const marks = [...others.map((other) => other.mark), unfinished()].filter((mark) => mark !== null);
    if (marks.length === 0) return;
    ctx.setTransform(canvas.width / size.width, 0, 0, canvas.height / size.height, 0, 0);
    paintSketchItems(ctx, size, marks, blank);
  };
  // A frame asked for before a render must paint what that render brought.
  const paintLatest = useRef(paintMarks);
  paintLatest.current = paintMarks;

  const scheduleMarks = (): void => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      paintLatest.current();
    });
  };

  useLayoutEffect(() => {
    if (shown === null) return;
    // Assigning a canvas size clears it even when the value is the same.
    for (const canvas of [sheetCanvas.current!, markCanvas.current!]) {
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    }
    const ctx = sheetCanvas.current!.getContext("2d");
    if (ctx !== null) {
      ctx.setTransform(pixelWidth / shown.width, 0, 0, pixelHeight / shown.height, 0, 0);
      paintSketch(ctx, shown, image, "screen");
    }
    paintMarks();
  }, [shown, image, pixelWidth, pixelHeight, fontLoads]);
  useLayoutEffect(paintMarks, [others]);

  // Canvas text paints in a fallback font until the webfont arrives, and does
  // not repaint by itself.
  useEffect(() => {
    // jsdom has no FontFaceSet.
    const fonts = document.fonts as FontFaceSet | undefined;
    if (doc === null || fonts === undefined) return;
    const loads = doc.items.flatMap((item) => {
      if (item.kind !== "text") return [];
      const font = sketchFont(doc, item.width);
      return fonts.check(font, item.text) ? [] : [fonts.load(font, item.text)];
    });
    if (loads.length === 0) return;
    let live = true;
    void Promise.allSettled(loads).then(() => {
      if (live) setFontLoads((count) => count + 1);
    });
    return () => {
      live = false;
    };
  }, [doc]);

  // A focused control that unmounts or becomes disabled drops focus to the
  // body, where the key handler below would no longer hear anything.
  const keepFocus = (): void => {
    const host = surface.current;
    const active = document.activeElement;
    if (host === null) return;
    if (host.contains(active) && active?.matches(":disabled")) host.focus({ preventScroll: true });
  };
  useLayoutEffect(keepFocus);

  const addMark = (body: SketchBody, style: { color: SketchColor; width: SketchWidth }, id: string): void => {
    const now = current();
    if (now === null) return;
    onEdit({ type: "add", items: [{ ...body, id, z: nextSketchZ(now), color: style.color, width: style.width }] });
  };

  const changeText = (next: OpenText | null): void => {
    typing.current = next;
    setOpenText(next);
    onTyping?.(next !== null && next.value.trim() !== "");
  };

  /** Closes the text box and keeps what it holds. False when none was open. */
  const commitText = (): boolean => {
    const text = typing.current;
    if (text === null) return false;
    changeText(null);
    if (text.value.trim() === "") return true;
    const ctx = sheetCanvas.current?.getContext("2d");
    const placed = ctx
      ? placeSketchText(ctx, size, text.width, text, text.value)
      : { x: text.x, y: text.y, text: text.value };
    addMark({ kind: "text", ...placed }, text, randomId());
    return true;
  };

  const dropGesture = (): void => {
    gesture.current = null;
    setErased(NOTHING_ERASED);
    scheduleMarks();
  };

  const commitGesture = (): void => {
    const now = gesture.current;
    if (now === null) return;
    dropGesture();
    if (now.tool === "eraser") {
      onEdit({ type: "remove", ids: now.erased });
      return;
    }
    const body = gestureBody(now);
    if (body !== null) addMark(body, now, markId.current);
  };

  useImperativeHandle(ref, () => ({
    finish() {
      commitText();
      commitGesture();
    },
    cancel() {
      if (commitText()) return true;
      if (gesture.current === null) return false;
      dropGesture();
      return true;
    },
    focus() {
      surface.current?.focus({ preventScroll: true });
    },
    visibleRegion() {
      const activeDoc = current();
      const canvasEl = sheetCanvas.current;
      const scrollEl = surface.current;
      if (!activeDoc || !canvasEl || !scrollEl) return null;
      const canvasRect = canvasEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();
      if (canvasRect.width <= 0 || canvasRect.height <= 0 || scrollRect.width <= 0 || scrollRect.height <= 0) {
        return null;
      }
      if (!actual) {
        return { x: 0, y: 0, w: activeDoc.width, h: activeDoc.height };
      }
      const left = Math.max(canvasRect.left, scrollRect.left);
      const top = Math.max(canvasRect.top, scrollRect.top);
      const right = Math.min(canvasRect.right, scrollRect.right);
      const bottom = Math.min(canvasRect.bottom, scrollRect.bottom);
      if (right <= left || bottom <= top) return null;
      const rx = activeDoc.width / canvasRect.width;
      const ry = activeDoc.height / canvasRect.height;
      const x1 = Math.max(0, Math.floor((left - canvasRect.left) * rx));
      const y1 = Math.max(0, Math.floor((top - canvasRect.top) * ry));
      const x2 = Math.min(activeDoc.width, Math.ceil((right - canvasRect.left) * rx));
      const y2 = Math.min(activeDoc.height, Math.ceil((bottom - canvasRect.top) * ry));
      if (x2 <= x1 || y2 <= y1) return null;
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    },
  }));

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const target = event.target;
    if (
      typing.current === null &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable))
    ) {
      return;
    }
    const key = event.nativeEvent;
    const pressed = (combo: string): boolean => matchesHotkey(key, combo);
    if (onSubmit !== undefined && pressed("mod+enter")) {
      onSubmit();
    } else if (typing.current !== null) {
      // Safari reports the Enter that ends a composition as key code 229.
      if (!pressed("enter") || key.keyCode === 229) return;
      commitText();
    } else if (!tools || disabled) {
      return;
    } else if (pressed("mod+z")) {
      onEdit("undo");
    } else if (pressed("mod+shift+z") || pressed("mod+y")) {
      onEdit("redo");
    } else {
      const next = TOOLS.find((option) => pressed(option.key));
      if (next === undefined) return;
      setTool(next.value);
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!event.isPrimary || event.button !== 0) return;
    const closedText = commitText();
    surface.current?.focus({ preventScroll: true });
    const now = current();
    if (closedText || !tools || disabled || tool === "move" || now === null) return;
    if (gesture.current !== null && gesture.current.pointerId !== event.pointerId) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const started = startGesture(
      { pointerId: event.pointerId, tool, color, width, pixel: size.width / rect.width },
      now,
      sketchPointAt(event, rect, size),
    );
    gesture.current = started;
    markId.current = randomId();
    setErased(started.erased);
    scheduleMarks();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!event.isPrimary) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const now = current();
    if (gesture.current?.pointerId === event.pointerId && now !== null) {
      gesture.current.pixel = size.width / rect.width;
      // Untrusted events and pointerup report an empty list.
      const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const sample of coalesced.length > 0 ? coalesced : [event.nativeEvent]) {
        const stroke: SketchGesture = gesture.current;
        extendGesture(stroke, now, sketchPointAt(sample, rect, size));
        if (stroke.tool !== "pen" || stroke.points.length < maxPoints) continue;
        commitGesture();
        gesture.current = { ...stroke, points: stroke.points.slice(-2) };
        markId.current = randomId();
      }
      if (gesture.current.tool === "eraser") setErased(gesture.current.erased);
      else scheduleMarks();
    }
    if (tools && !disabled) onLive?.(sketchPointAt(event, rect, size), unfinished());
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    onPointerMove(event);
    const now = gesture.current;
    commitGesture();
    if (now.tool === "text") {
      const [x, y] = now.points as [number, number];
      changeText({ x, y, color: now.color, width: now.width, value: "" });
    }
    // Replaces an update that still waits with the stroke in it.
    onLive?.(sketchPointAt(event, event.currentTarget.getBoundingClientRect(), size), null);
  };

  const palette = sketchPalette(blank);
  const textContext = openText === null ? null : sheetCanvas.current?.getContext("2d");

  return (
    <div
      ref={surface}
      tabIndex={-1}
      data-focus-ring="none"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        // A press on the backdrop moves focus to the body after this event.
        if (event.relatedTarget === null) requestAnimationFrame(keepFocus);
      }}
    >
      {header}

      {tools && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2">
          <ChoiceCapsule
            label="Tool"
            value={tool}
            options={actual ? ACTUAL_TOOLS : FIT_TOOLS}
            onChange={setTool}
            disabled={disabled}
            optionClassName="max-[899px]:min-h-11 max-[899px]:min-w-11"
          />
          <div role="group" aria-label="Color" className="flex items-center gap-0.5">
            {SKETCH_COLORS.filter((name) => !blank || name !== "white").map((name) => (
              <IconButton
                key={name}
                label={blank && name === "ink" ? "Soft white" : COLOR_LABEL[name]}
                pressed={color === name}
                disabled={disabled}
                onClick={() => setColor(name)}
                className={cn("max-[899px]:size-11", color === name && "ring-1 ring-inset ring-ink-mid")}
              >
                <span
                  aria-hidden
                  className="size-3.5 rounded-full border border-line-strong"
                  style={{ backgroundColor: palette[name] }}
                />
              </IconButton>
            ))}
          </div>
          <ChoiceCapsule
            label="Width"
            value={width}
            options={WIDTHS}
            onChange={setWidth}
            disabled={disabled}
            optionClassName="max-[899px]:min-h-11 max-[899px]:min-w-11"
          />
          <div className="flex items-center gap-2">
            <Button
              title="Undo"
              keys={formatHotkey("mod+z")}
              disabled={disabled || !canUndo}
              onClick={() => onEdit("undo")}
              className="max-[899px]:min-h-11"
            >
              Undo
            </Button>
            <Button
              title="Redo"
              keys={formatHotkey("mod+shift+z")}
              disabled={disabled || !canRedo}
              onClick={() => onEdit("redo")}
              className="max-[899px]:min-h-11"
            >
              Redo
            </Button>
          </div>
        </div>
      )}

      <div
        className="flex min-h-0 flex-1 bg-sunken p-3"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest("canvas, textarea, input, select, button, [contenteditable='true'], [role='button']")
          ) {
            return;
          }
          surface.current?.focus({ preventScroll: true });
        }}
      >
        {/* Clip, not hidden, when fitted: focusing the text box must not scroll it. */}
        <div
          ref={area}
          className={cn(
            "min-h-0 min-w-0 flex-1",
            actual ? "overflow-auto overscroll-contain" : "overflow-clip [overflow-clip-margin:2px]",
          )}
        >
          <div className={cn("grid min-h-full min-w-full place-items-center", actual && "w-max")}>
            {doc === null ? (
              placeholder
            ) : (
              <div
                className="relative ring-1 ring-line-strong"
                style={{ width: viewWidth, height: viewHeight, background: blank ? SKETCH_PAPER_BACKGROUND : undefined }}
              >
                <canvas ref={sheetCanvas} aria-hidden className="absolute inset-0 size-full" />
                <canvas
                  ref={markCanvas}
                  role="img"
                  aria-label="Drawing area"
                  className={cn(
                    "absolute inset-0 size-full",
                    tool === "move" || !tools ? "touch-auto" : "touch-none",
                    tools && (tool === "text" ? "cursor-text" : tool !== "move" && "cursor-crosshair"),
                  )}
                  // The default would move focus. After a tap it runs later than
                  // pointerup, so it would close the text box that just opened.
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerLeave={() => onLive?.(null, null)}
                  onPointerCancel={(event) => {
                    if (gesture.current?.pointerId === event.pointerId) dropGesture();
                    onLive?.(null, null);
                  }}
                />
                {others.map(({ author, x, y }) => (
                  <span
                    key={author.key}
                    aria-hidden
                    className="pointer-events-none absolute flex items-start"
                    style={{ left: x * scale, top: y * scale }}
                  >
                    <span className="-ml-1 -mt-1 size-2 shrink-0 rounded-full border border-surface bg-signal" />
                    <span className="mt-1 max-w-32 truncate rounded border border-line bg-raised px-1 text-[11px] text-ink">
                      {author.name}
                    </span>
                  </span>
                ))}
                {agentPreview !== null && (
                  <span
                    aria-hidden
                    data-testid="solo-agent-cursor"
                    className="pointer-events-none absolute flex items-start"
                    style={{ left: agentPreview.x * scale, top: agentPreview.y * scale }}
                  >
                    <span className="-ml-1 -mt-1 size-2 shrink-0 rounded-full border border-surface bg-signal" />
                    <span className="mt-1 max-w-32 truncate rounded border border-line bg-raised px-1 text-[11px] text-ink">
                      {agentPreview.label ?? "Agent"}
                    </span>
                  </span>
                )}
                {openText !== null && (
                  <textarea
                    autoFocus
                    aria-label="Text"
                    maxLength={MAX_TEXT_LENGTH}
                    value={openText.value}
                    onChange={(event) => changeText({ ...openText, value: event.target.value })}
                    onBlur={commitText}
                    className="absolute m-0 resize-none overflow-hidden whitespace-pre-wrap border-0 bg-transparent p-0 ring-1 ring-signal [overflow-wrap:anywhere]"
                    style={{
                      ...(textContext && textFrame(textContext, size, scale, openText)),
                      font: sketchFont(size, openText.width),
                      fontSize: SKETCH_TEXT[openText.width] * sketchUnit(size) * scale,
                      lineHeight: SKETCH_LINE_HEIGHT,
                      // The app's font features do not apply to canvas text.
                      fontFeatureSettings: "normal",
                      color: palette[openText.color],
                      textShadow: blank
                        ? undefined
                        : `0 0 3px ${palette[openText.color === "white" ? "ink" : "white"]}`,
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {footer}
    </div>
  );
}

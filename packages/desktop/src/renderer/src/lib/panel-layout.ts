export const SIDEBAR_DEFAULT_WIDTH = 312;
export const SIDEBAR_MIN_WIDTH = 224;
export const SIDEBAR_MAX_WIDTH = 512;
export const BROWSER_PANE_DEFAULT_WIDTH = 560;
export const BROWSER_PANE_MIN_WIDTH = 360;
export const BROWSER_PANE_MAX_WIDTH = 1600;
export const DEVICE_PANE_DEFAULT_WIDTH = 420;
export const DEVICE_PANE_MIN_WIDTH = 300;
export const DEVICE_PANE_MAX_WIDTH = 900;
export const DIFF_PANE_DEFAULT_WIDTH = 680;
export const DIFF_PANE_MIN_WIDTH = 400;
export const DIFF_PANE_MAX_WIDTH = 1600;
export const EDITOR_PANE_DEFAULT_WIDTH = 640;
export const EDITOR_PANE_MIN_WIDTH = 360;
export const EDITOR_PANE_MAX_WIDTH = 1600;
export const CANVAS_PANE_DEFAULT_WIDTH = 680;
export const CANVAS_PANE_MIN_WIDTH = 360;
export const CANVAS_PANE_MAX_WIDTH = 1600;
export const SESSION_CARD_DEFAULT_WIDTH = 304;
export const SESSION_CARD_MIN_WIDTH = 304;
export const SESSION_CARD_MAX_WIDTH = 480;
/** Gap on each side of the session card. */
export const SESSION_CARD_INSET = 12;
export const MAIN_CONTENT_MIN_WIDTH = 320;
/**
 * The desktop transcript floor while no split pane shares the column
 * (issue #1042): the sidebar gives room, and the session card undocks, before
 * the column falls under a readable measure. A split pane is deliberate
 * content, so its posture keeps the bare 320px collapse guard.
 */
export const DESKTOP_CONTENT_MIN_WIDTH = 560;
export const PANEL_KEYBOARD_STEP = 16;

/** The pages the session card opens inside itself; the main card is the absence of one. */
export type SessionCardPage =
  | "todos"
  | "agents"
  | "jobs"
  | "plans"
  | "localFiles"
  | "btw"
  | "multiplayer"
  | "session"
  | "swarm";

export type DesktopPanel =
  | "sidebar"
  | "sessionCard"
  | "browserPane"
  | "devicePane"
  | "diffPane"
  | "editorPane"
  | "canvasPane";

/** The panes that can take the split column beside the transcript. */
export type SplitKind = "browserPane" | "devicePane" | "diffPane" | "editorPane" | "canvasPane";

/** The pane occupying the split column, at its stored width preference. */
export interface SplitSlot {
  kind: SplitKind;
  width: number;
}

const PANEL_BOUNDS = {
  sidebar: {
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    min: SIDEBAR_MIN_WIDTH,
    max: SIDEBAR_MAX_WIDTH,
  },
  sessionCard: {
    defaultWidth: SESSION_CARD_DEFAULT_WIDTH,
    min: SESSION_CARD_MIN_WIDTH,
    max: SESSION_CARD_MAX_WIDTH,
  },
  browserPane: {
    defaultWidth: BROWSER_PANE_DEFAULT_WIDTH,
    min: BROWSER_PANE_MIN_WIDTH,
    max: BROWSER_PANE_MAX_WIDTH,
  },
  devicePane: {
    defaultWidth: DEVICE_PANE_DEFAULT_WIDTH,
    min: DEVICE_PANE_MIN_WIDTH,
    max: DEVICE_PANE_MAX_WIDTH,
  },
  diffPane: {
    defaultWidth: DIFF_PANE_DEFAULT_WIDTH,
    min: DIFF_PANE_MIN_WIDTH,
    max: DIFF_PANE_MAX_WIDTH,
  },
  editorPane: {
    defaultWidth: EDITOR_PANE_DEFAULT_WIDTH,
    min: EDITOR_PANE_MIN_WIDTH,
    max: EDITOR_PANE_MAX_WIDTH,
  },
  canvasPane: {
    defaultWidth: CANVAS_PANE_DEFAULT_WIDTH,
    min: CANVAS_PANE_MIN_WIDTH,
    max: CANVAS_PANE_MAX_WIDTH,
  },
} as const;

export function clampPanelWidth(panel: DesktopPanel, value: number): number {
  const bounds = PANEL_BOUNDS[panel];
  const finite = Number.isFinite(value) ? value : bounds.defaultWidth;
  return Math.min(bounds.max, Math.max(bounds.min, finite));
}

/**
 * The Canvas width until the user picks one. Wide windows give it more, but
 * never the room the default sidebar, transcript, and docked card need.
 */
export function canvasPaneDefaultWidth(viewportWidth: number): number {
  const room =
    viewportWidth -
    SIDEBAR_DEFAULT_WIDTH -
    DESKTOP_CONTENT_MIN_WIDTH -
    SESSION_CARD_DEFAULT_WIDTH -
    2 * SESSION_CARD_INSET;
  return Math.max(
    CANVAS_PANE_DEFAULT_WIDTH,
    Math.min(CANVAS_PANE_MAX_WIDTH, Math.floor(viewportWidth * 0.4), room),
  );
}

export interface DesktopPanelWidthsInput {
  viewportWidth: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  /** The pane taking a split column beside the transcript, or null when none does. */
  split: SplitSlot | null;
}

export interface DesktopPanelWidths {
  sidebarWidth: number;
  splitWidth: number;
  sidebarAllowedMax: number;
  splitAllowedMax: number;
  /**
   * False when the split budget cannot hold the split pane at its minimum
   * beside the transcript reserve; the pane then renders in the column posture
   * without touching its stored fullscreen flag.
   */
  splitFits: boolean;
}

/**
 * Resolves committed preferences against the shared desktop width budget.
 * The project sidebar yields first, then the split pane. The transcript
 * reserve is never counted as resizable space.
 */
export function resolveDesktopPanelWidths({
  viewportWidth,
  sidebarWidth,
  sidebarCollapsed,
  split,
}: DesktopPanelWidthsInput): DesktopPanelWidths {
  const viewport = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const sidebarPreference = clampPanelWidth("sidebar", sidebarWidth);
  const splitBounds = split === null ? null : PANEL_BOUNDS[split.kind];
  // No split pane means the column is prose: it keeps its readable measure.
  // A split pane is deliberate content beside the transcript, so only the
  // bare collapse guard applies (issue #1042).
  const contentMin = split === null ? DESKTOP_CONTENT_MIN_WIDTH : MAIN_CONTENT_MIN_WIDTH;
  const variableBudget = Math.max(0, viewport - contentMin);

  // The variable set: every open/expanded pane at its preference, reduced in
  // yield order (sidebar, split pane) down to its minimum until
  // the set fits the budget. A pane outside the set contributes 0.
  let effectiveSidebar = sidebarCollapsed ? 0 : sidebarPreference;
  let effectiveSplit = split === null ? 0 : clampPanelWidth(split.kind, split.width);
  let overflow = Math.max(0, effectiveSidebar + effectiveSplit - variableBudget);
  if (!sidebarCollapsed) {
    const reduction = Math.min(overflow, Math.max(0, effectiveSidebar - SIDEBAR_MIN_WIDTH));
    effectiveSidebar -= reduction;
    overflow -= reduction;
  }
  if (splitBounds !== null) {
    effectiveSplit -= Math.min(overflow, Math.max(0, effectiveSplit - splitBounds.min));
  }

  // Each pane's ceiling is what the budget leaves after the other's effective
  // width, never below its own minimum so the resize handle keeps a range.
  const sidebarAllowedMax = sidebarCollapsed
    ? SIDEBAR_MAX_WIDTH
    : Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, variableBudget - effectiveSplit),
      );
  const splitRoom = variableBudget - effectiveSidebar;
  if (splitBounds !== null && splitRoom < splitBounds.min) {
    // The pane falls back to the column posture, so the split it reserved is
    // not rendered: the sidebar gets the budget back.
    return {
      ...resolveDesktopPanelWidths({
        viewportWidth,
        sidebarWidth,
        sidebarCollapsed,
        split: null,
      }),
      splitFits: false,
    };
  }
  const splitAllowedMax =
    splitBounds === null
      ? BROWSER_PANE_MAX_WIDTH
      : Math.max(splitBounds.min, Math.min(splitBounds.max, splitRoom));

  return {
    sidebarWidth: effectiveSidebar,
    splitWidth: effectiveSplit,
    sidebarAllowedMax,
    splitAllowedMax,
    splitFits: true,
  };
}

export interface SessionCardLayout {
  /** The card can sit beside the transcript. */
  room: boolean;
  width: number;
  allowedMax: number;
}

/**
 * Where the session card fits in a transcript column `columnWidth` wide. It
 * docks only when the transcript keeps its readable measure, and gives way
 * before every other panel by undocking, so it takes no part in
 * `resolveDesktopPanelWidths`. `columnFree` is false while something other
 * than the transcript owns the column.
 */
export function resolveSessionCard(
  columnWidth: number,
  preferredWidth: number,
  columnFree: boolean,
): SessionCardLayout {
  const gaps = 2 * SESSION_CARD_INSET;
  const dockMax = Math.min(SESSION_CARD_MAX_WIDTH, columnWidth - DESKTOP_CONTENT_MIN_WIDTH - gaps);
  const room = columnFree && dockMax >= SESSION_CARD_MIN_WIDTH;
  const allowedMax = room
    ? dockMax
    : Math.max(0, Math.min(SESSION_CARD_MAX_WIDTH, columnWidth - gaps));
  return { room, allowedMax, width: Math.min(clampPanelWidth("sessionCard", preferredWidth), allowedMax) };
}

export interface DockedSidebarWidth {
  sidebarWidth: number;
  sidebarAllowedMax: number;
  /** True when the hinge, not the preference, sets the width: no resize handle. */
  pinned: boolean;
}

/** The compact shell's docked sidebar: only the transcript reserve is fixed; a book-posture hinge pins the width. */
export function resolveDockedSidebarWidth(
  viewportWidth: number,
  sidebarWidth: number,
  hingeX: number | null,
): DockedSidebarWidth {
  const viewport = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const sidebarAllowedMax = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewport - MAIN_CONTENT_MIN_WIDTH));
  const clampToRoom = (width: number) => Math.max(SIDEBAR_MIN_WIDTH, Math.min(sidebarAllowedMax, width));
  if (hingeX !== null && Number.isFinite(hingeX)) {
    return { sidebarWidth: clampToRoom(hingeX), sidebarAllowedMax, pinned: true };
  }
  return { sidebarWidth: clampToRoom(clampPanelWidth("sidebar", sidebarWidth)), sidebarAllowedMax, pinned: false };
}

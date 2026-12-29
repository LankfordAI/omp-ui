// Browser pane domain (issue #519, ADR-0029): the renderer's posture on each
// tab's shared page, the ensure handshake with main, the state pushes that
// drive the agent badge and the #530 auto-open, and the hand-back queue that
// feeds a page screenshot and URL into the composer.
import type { BrowserPaneEnsureResult } from "@omp-ui/core/browser-pane";
import { backend } from "../../backend";
import { isCompactShell } from "../../lib/responsive";
import type { GetState, SetState, StoreMachinery } from "./shared";
import type { BrowserPaneView, UiStore } from "../types";

export type BrowserPaneSlice = Pick<
  UiStore,
  | "openBrowserPane"
  | "closeBrowserPane"
  | "toggleBrowserPane"
  | "setBrowserPaneFullscreen"
  | "setBrowserPaneSource"
  | "ensureBrowserPane"
  | "handleBrowserPaneState"
  | "noteBrowserPaneFrame"
  | "queueComposerAttachment"
  | "queueComposerReplacement"
  | "queueComposerDocument"
  | "queueComposerText"
  | "queueComposerAnnotations"
  | "queueComposerReferences"
  | "drainComposerQueue"
>;

/** A tab that has never shown its pane: closed, split, nothing asked of main. */
export function freshBrowserPaneView(): BrowserPaneView {
  return {
    open: false,
    fullscreen: false,
    source: "embedded",
    agentOpened: false,
    ensure: "idle",
    unavailableReason: null,
    state: null,
    frame: null,
  };
}

/**
 * Ensure generations are global and monotonic — the `nextCompactionUsageGeneration`
 * idiom. The captured value lives in the tab runtime, so a reboot that discards
 * the runtime, or a later ensure for the same tab, makes an in-flight answer
 * fail its comparison and land nowhere.
 */
let nextEnsureGeneration = 0;

export function createBrowserPaneSlice(
  set: SetState,
  get: GetState,
  m: StoreMachinery,
): BrowserPaneSlice {
  const patchPane = (tabId: string, patch: Partial<BrowserPaneView>): void => {
    set((s) => {
      const tab = s.rpc[tabId];
      if (!tab) return s;
      return {
        rpc: { ...s.rpc, [tabId]: { ...tab, browserPane: { ...tab.browserPane, ...patch } } },
      };
    });
  };

  const ensureBrowserPane = async (tabId: string): Promise<void> => {
    const tab = get().rpc[tabId];
    if (tab === undefined) return;
    // Guests cannot invoke mutating browser-pane:ensure on the host; adopt
    // availability directly from host-pushed browser-pane:state instead.
    if (get().state?.guestSession !== null && get().state?.guestSession !== undefined) {
      if (tab.browserPane.state?.alive) patchPane(tabId, { ensure: "available", unavailableReason: null });
      return;
    }
    const generation = ++nextEnsureGeneration;
    // Take the runtime slot first: `patchRuntime` never invents an owner.
    m.runtime(tabId);
    m.patchRuntime(tabId, { browserPaneEnsureGeneration: generation });
    patchPane(tabId, { ensure: "pending" });
    let result: BrowserPaneEnsureResult;
    try {
      result = await backend.browserPaneEnsure(tabId);
    } catch (err) {
      // The transport failed (an unreachable instance, most likely): nothing
      // can be served for this session right now, which is what the not-live
      // face tells the user. The last frame stays on screen.
      console.warn("[browser-pane] browserPaneEnsure failed:", err);
      if (m.runtime(tabId).browserPaneEnsureGeneration === generation)
        patchPane(tabId, { ensure: "not-live" });
      return;
    }
    if (
      get().rpc[tabId] === undefined ||
      m.runtime(tabId).browserPaneEnsureGeneration !== generation
    )
      return;
    switch (result.status) {
      case "available":
        patchPane(tabId, {
          ensure: "available",
          unavailableReason: null,
          state: result.state,
          frame: result.frame,
        });
        return;
      case "unavailable":
        patchPane(tabId, { ensure: "unavailable", unavailableReason: result.reason });
        return;
      case "missing-session":
      case "not-live":
      case "terminal":
        patchPane(tabId, { ensure: "not-live", unavailableReason: null });
        return;
    }
  };

  const openPane = (tabId: string, agentOpened: boolean): void => {
    const tab = get().rpc[tabId];
    if (tab === undefined) return;
    // One split slot: the device and diff panes yield to the browser pane (#1006, #1430).
    if (tab.devicePane.open) get().closeDevicePane(tabId);
    if (tab.diffPane.open) get().closeDiffPane(tabId);
    if (tab.editorPane.open) get().closeEditorPane(tabId);
    // Optimistic local patch (zero latency for the actor) plus the
    // session-level publish: every other viewer adopts it from main's next
    // state push (#556). A notify — a down instance fails silently and the
    // local patch simply stands until rejoin.
    patchPane(tabId, { open: true, agentOpened });
    if (isCompactShell()) get().showCompactSurface("browser-pane");
    if ((tab.browserPane.source ?? "embedded") === "embedded") {
      if (get().state?.guestSession === null || get().state?.guestSession === undefined) {
        backend.browserPaneSetOpen(tabId, true);
      }
      void ensureBrowserPane(tabId);
    }
  };

  const openBrowserPane = (tabId: string): void => {
    // Every call that reaches here is a user action (palette, HUD globe,
    // toggle), so the pane leaves agent custody — a later detach must not
    // auto-close what the user opened deliberately.
    get().hideCanvas(tabId);
    openPane(tabId, false);
  };

  /** The #530 auto-open: same posture publish, but the pane is under agent
   * custody and closes again on the detach edge. */
  const openBrowserPaneByAgent = (tabId: string): void => {
    openPane(tabId, true);
  };

  const closeBrowserPane = (tabId: string): void => {
    const prev = get().rpc[tabId]?.browserPane;
    patchPane(tabId, { open: false, fullscreen: false, agentOpened: false });
    if (isCompactShell()) get().closeCompactSurface();
    if (prev?.source !== "firefox" && (get().state?.guestSession === null || get().state?.guestSession === undefined)) {
      backend.browserPaneSetOpen(tabId, false);
    }
  };

  return {
    openBrowserPane,
    closeBrowserPane,
    ensureBrowserPane,
    toggleBrowserPane(tabId) {
      const canvasLayout = get().canvasByTab[tabId]?.layout;
      if (canvasLayout !== undefined && canvasLayout !== "hidden") {
        get().hideCanvas(tabId);
        if (!get().rpc[tabId]?.browserPane.open) openBrowserPane(tabId);
        return;
      }
      if (get().rpc[tabId]?.browserPane.open) closeBrowserPane(tabId);
      else openBrowserPane(tabId);
    },
    setBrowserPaneFullscreen(tabId, on) {
      patchPane(tabId, { fullscreen: on });
    },
    setBrowserPaneSource(tabId, source) {
      const prev = get().rpc[tabId]?.browserPane;
      if (!prev || prev.source === source) return;
      patchPane(tabId, { source, frame: null });
      if (source === "firefox") {
        if (prev.open) backend.browserPaneSetOpen(tabId, false);
      } else if (prev.open) {
        backend.browserPaneSetOpen(tabId, true);
        void ensureBrowserPane(tabId);
      }
    },
    handleBrowserPaneState(tabId, state) {
      const previous = get().rpc[tabId]?.browserPane;
      if (previous === undefined) return;
      // A destroyed page (crash, data clear, hibernation) takes its answer with
      // it: back to idle so a mounted pane re-asks main, which recreates the
      // page or reports that the session is no longer live.
      const isGuest = get().state?.guestSession !== null && get().state?.guestSession !== undefined;
      const ensure = !state.alive
        ? previous.ensure === "available" ? "idle" : previous.ensure
        : isGuest ? "available" : previous.ensure;
      // A host predating this field sends no `open` (ADR-0028 version skew):
      // keep the local posture rather than closing a pane that is genuinely
      // open. Main's flag is authoritative whenever it is present (#556).
      if (previous.source === "firefox") {
        // While Firefox is selected, embedded state pushes update cached state only
        // and cannot steal the slot or trigger auto-open.
        patchPane(tabId, { state, ensure });
        return;
      }
      patchPane(tabId, { state, open: state.open ?? previous.open, ensure });
      // The #530 auto-open: the agent just connected to a pane the user is not
      // looking at. A tab with no observed state has, by definition, had no
      // agent attached yet. Any later push — a page load, acting ↔ attached —
      // leaves a deliberately closed pane closed. An agent attach does not set
      // `open`, so this path still runs openBrowserPane, which publishes it.
      const wasDetached = (previous.state?.agent ?? "detached") === "detached";
      if (wasDetached && state.agent !== "detached" && !previous.open) {
        openBrowserPaneByAgent(tabId);
        return;
      }
      // The symmetric close: the agent's last CDP client left. A pane the
      // auto-open opened collapses with the agent's custody — mid-turn the
      // bridge count can dip between the agent's tool calls, so the close
      // defers to the turn's agent_end instead of flapping the split.
      const wasAttached = (previous.state?.agent ?? "detached") !== "detached";
      if (
        wasAttached &&
        state.agent === "detached" &&
        previous.open &&
        previous.agentOpened &&
        get().rpc[tabId]?.status !== "running"
      ) {
        closeBrowserPane(tabId);
        return;
      }
      // Surfaced by another view's open. `compactSurface` is app-global, not
      // per-tab, so a BACKGROUND tab must never claim it (#549): only the tab
      // the client is actually on may mount the sheet, and only the compact
      // shell has a sheet at all — desktop shows the split from `open`. App's
      // active-tab effect does not re-run on a posture push, hence the show
      // here.
      if (
        state.open === true &&
        !previous.open &&
        get().activeTabId === tabId &&
        isCompactShell()
      )
        get().showCompactSurface("browser-pane");
      // The symmetric close: a remote close on the tab in view takes its
      // sheet down (App's active-tab effect does not re-run here either).
      else if (
        state.open === false &&
        previous.open &&
        get().activeTabId === tabId &&
        isCompactShell()
      )
        get().closeCompactSurface();
    },
    noteBrowserPaneFrame(tabId, header) {
      const frame = get().rpc[tabId]?.browserPane.frame;
      if (
        frame &&
        frame.width === header.width &&
        frame.height === header.height &&
        frame.dsf === header.dsf
      )
        return;
      patchPane(tabId, { frame: header });
    },
    queueComposerAttachment(tabId, image, text) {
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              composerQueue: {
                ...queue,
                images: [...queue.images, image],
                text: text === "" ? queue.text : [...queue.text, text],
              },
            },
          },
        };
      });
    },
    queueComposerReplacement(tabId, current, next) {
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              composerQueue: {
                ...queue,
                replacements: [...(queue.replacements ?? []), { current, next }],
              },
            },
          },
        };
      });
    },
    queueComposerDocument(tabId, document, text) {
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              composerQueue: {
                ...queue,
                documents: [...(queue.documents ?? []), document],
                text: text === "" ? queue.text : [...queue.text, text],
              },
            },
          },
        };
      });
    },
    queueComposerText(tabId, text) {
      if (text === "") return;
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: { ...tab, composerQueue: { ...queue, text: [...queue.text, text] } },
          },
        };
      });
    },
    queueComposerAnnotations(tabId, annotations) {
      if (annotations.length === 0) return;
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              composerQueue: { ...queue, annotations: [...(queue.annotations ?? []), ...annotations] },
            },
          },
        };
      });
    },
    queueComposerReferences(tabId, references) {
      if (references.length === 0) return;
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        const queue = tab.composerQueue ?? { images: [], text: [] };
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              composerQueue: { ...queue, references: [...(queue.references ?? []), ...references] },
            },
          },
        };
      });
    },
    drainComposerQueue(tabId) {
      const tab = get().rpc[tabId];
      const queue = tab?.composerQueue;
      if (tab === undefined || queue === undefined) return null;
      set((s) => {
        const current = s.rpc[tabId];
        if (!current) return s;
        return { rpc: { ...s.rpc, [tabId]: { ...current, composerQueue: undefined } } };
      });
      return queue;
    },
  };
}

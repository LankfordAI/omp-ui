import { useEffect } from "react";
import { useStore } from "../store";
import { isTypingTarget } from "./hotkeys";
import { useKeybinding } from "./keybindings";

/**
 * Hold-to-talk and talk-lock for live voice (ADR-0070, ADR-0109):
 * - Hold `R` (unless rebound, issue #998) outside a text field to talk;
 *   releasing `R` or blurring the window ends the hold so a lost keyup after
 *   Alt-Tab cannot stick the mic open.
 * - `Shift+R` toggles talk-lock, which stays latched across window blur until
 *   explicitly unlocked (`Shift+R` again, pressing `R`, or clicking unlock).
 * - `Escape` cancels an active buffered capture without committing.
 * Dictation's listener is suppressed while a call is open (#805), so a press
 * never reaches both.
 */
export function useLiveTalkHotkey(
  tabId: string,
  viewed: boolean,
  extraFrame: HTMLIFrameElement | null = null,
): void {
  const enabled = useStore((s) => {
    const live = s.rpc[tabId]?.live;
    return viewed && s.activeTabId === tabId && s.liveVoice[tabId]?.armed === true &&
      live != null && !live.ended;
  });
  const connectionId = useStore((s) => s.rpc[tabId]?.live?.connectionId ?? null);
  const setLiveTalking = useStore((s) => s.setLiveTalking);
  const setLiveTalkLocked = useStore((s) => s.setLiveTalkLocked);
  const cancelLiveTalking = useStore((s) => s.cancelLiveTalking);
  const holdKey = useKeybinding("holdToTalk");
  useEffect(() => {
    if (!enabled) return;
    let held = false;
    const isR = (e: KeyboardEvent): boolean =>
      !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey &&
      e.key.toLowerCase() === holdKey;
    const release = (): void => {
      if (!held) return;
      held = false;
      // When talk-lock is latched, blur/release does not end capture.
      if (useStore.getState().liveVoice[tabId]?.talkLocked === true) return;
      void setLiveTalking(tabId, false);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const badge = useStore.getState().liveVoice[tabId];
        if (badge?.talking === true || badge?.talkLocked === true) {
          e.preventDefault();
          held = false;
          cancelLiveTalking(tabId);
        }
        return;
      }
      if (e.repeat || !isR(e) || isTypingTarget(e.target)) return;
      const locked = useStore.getState().liveVoice[tabId]?.talkLocked === true;
      if (e.shiftKey) {
        e.preventDefault();
        held = false;
        void setLiveTalkLocked(tabId, !locked);
        return;
      }
      if (locked) {
        // Pressing bare R while locked unlocks and commits.
        e.preventDefault();
        void setLiveTalkLocked(tabId, false);
        return;
      }
      if (held) return;
      held = true;
      void setLiveTalking(tabId, true);
    };
    const onKeyUp = (e: KeyboardEvent): void => { if (isR(e)) release(); };
    const onParentBlur = (): void => {
      if (extraFrame !== null && document.activeElement === extraFrame) return;
      release();
    };
    const onChildBlur = (): void => {
      if (document.hasFocus()) return;
      release();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onParentBlur);
    let unbindFrame: (() => void) | null = null;
    const bindFrame = (): void => {
      unbindFrame?.();
      unbindFrame = null;
      if (extraFrame === null) return;
      let childWin: Window | null;
      try {
        childWin = extraFrame.contentWindow;
        if (childWin === null) return;
        childWin.addEventListener("keydown", onKeyDown);
        childWin.addEventListener("keyup", onKeyUp);
        childWin.addEventListener("blur", onChildBlur);
      } catch {
        return;
      }
      const bound = childWin;
      unbindFrame = () => {
        try {
          bound.removeEventListener("keydown", onKeyDown);
          bound.removeEventListener("keyup", onKeyUp);
          bound.removeEventListener("blur", onChildBlur);
        } catch {
          // The child frame may have navigated away or detached.
        }
      };
    };
    if (extraFrame !== null) {
      extraFrame.addEventListener("load", bindFrame);
      bindFrame();
    }
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onParentBlur);
      extraFrame?.removeEventListener("load", bindFrame);
      unbindFrame?.();
      release();
    };
  }, [cancelLiveTalking, connectionId, enabled, extraFrame, holdKey, setLiveTalking, setLiveTalkLocked, tabId]);
}

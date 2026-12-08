import { useEffect } from "react";
import { useStore } from "../store";
import { isTypingTarget } from "./hotkeys";
import { useKeybinding } from "./keybindings";

/**
 * Hold-to-talk for live voice (ADR-0070): the #707 bare-R gesture, on the
 * hold-to-talk key (`R` unless rebound, issue #998). Dictation's
 * listener is suppressed while a call is open (#805), so a press never
 * reaches both. Same guards: no modifiers, no auto-repeat, no composition,
 * never from a text field; the release lands from anywhere, and window blur
 * or teardown releases a held key (no keyup arrives after alt-Tab).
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
      void setLiveTalking(tabId, false);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (held || e.repeat || e.shiftKey || !isR(e) || isTypingTarget(e.target)) return;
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
  }, [connectionId, enabled, extraFrame, holdKey, setLiveTalking, tabId]);
}

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveTheme, type ThemeSource } from "@omp-ui/core/theme";
import { sourceFromDraft } from "@omp-ui/core/theme-file";
import { BACKDROP_SCENE_FRAME_NAME } from "@omp-ui/core/theme-backdrop";
import type { ThemeOrigin } from "@omp-ui/core/theme-origin";
import { applyBackdropMotion } from "../lib/backdrop-motion";
import { applyTheme } from "../lib/themes";
import { BackdropLayer } from "./BackdropLayer";

const SCENE_DOC = "<!doctype html><html><body><svg></svg></body></html>";
const mockAsset = {
  current: {
    url: "blob:anim",
    stillUrl: "blob:still",
    sceneFrameDoc: SCENE_DOC,
    kind: "scene",
    mime: "image/svg+xml",
  } as {
    url: string;
    stillUrl: string;
    sceneFrameDoc?: string;
    kind: "image" | "scene" | "video";
    mime: string;
  },
};
const applyBackdropChromeMock = vi.fn();

vi.mock("../lib/backdrop", () => ({
  loadBackdropAsset: async () => mockAsset.current,
  applyBackdropChrome: (...args: unknown[]) => applyBackdropChromeMock(...args),
  useDraftBackdropAsset: () => null,
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const originalMatchMedia = window.matchMedia;
afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  applyBackdropChromeMock.mockReset();
  mockAsset.current = {
    url: "blob:anim",
    stillUrl: "blob:still",
    sceneFrameDoc: SCENE_DOC,
    kind: "scene",
    mime: "image/svg+xml",
  };
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

function sceneTheme(origin: ThemeOrigin | null): ThemeSource {
  return {
    ...sourceFromDraft("custom-scene", "Scene", { canvas: "#1a1b26" }),
    backdrop: { assetHash: "f".repeat(64), kind: "scene", mime: "image/svg+xml", blur: 12 },
    ...(origin !== null ? { origin } : {}),
  };
}

const ORIGIN = { repository: "o/r", path: "a.json", commit: "a".repeat(40), blob: "b".repeat(40) };

async function mountScene(source: ThemeSource): Promise<HTMLDivElement> {
  applyBackdropMotion(true);
  applyTheme(deriveTheme(source));
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<BackdropLayer />);
  });
  return host;
}

describe("BackdropLayer repository scenes (#1178)", () => {
  it("keeps an installed theme's scene still until its Animate switch is on", async () => {
    const host = await mountScene(sceneTheme({ ...ORIGIN, animate: false }));
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:still");
  });

  it("animates an installed scene the user allowed, and any non-repository scene, inside a sandboxed iframe", async () => {
    const host1 = await mountScene(sceneTheme({ ...ORIGIN, animate: true }));
    const frame1 = host1.querySelector("iframe");
    expect(frame1).not.toBeNull();
    expect(frame1!.getAttribute("name")).toBe(BACKDROP_SCENE_FRAME_NAME);
    expect(frame1!.getAttribute("sandbox")).toBe("");
    expect(frame1!.getAttribute("srcdoc")).toBe(SCENE_DOC);
    expect(frame1!.getAttribute("tabindex")).toBe("-1");
    expect(host1.querySelector("img")).toBeNull();

    act(() => root!.unmount());
    root = null;
    const host2 = await mountScene(sceneTheme(null));
    const frame2 = host2.querySelector("iframe");
    expect(frame2).not.toBeNull();
    expect(frame2!.getAttribute("name")).toBe(BACKDROP_SCENE_FRAME_NAME);
    expect(frame2!.getAttribute("sandbox")).toBe("");
    expect(frame2!.getAttribute("srcdoc")).toBe(SCENE_DOC);
  });

  it("swaps animating scenes back to stillUrl img when motion is off, hidden, or reduced-motion", async () => {
    const host = await mountScene(sceneTheme(null));
    expect(host.querySelector("iframe")).not.toBeNull();

    await act(async () => {
      applyBackdropMotion(false);
    });
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:still");

    await act(async () => {
      applyBackdropMotion(true);
    });
    expect(host.querySelector("iframe")).not.toBeNull();

    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:still");
  });

  it("falls back to img when sceneFrameDoc is absent", async () => {
    mockAsset.current = { url: "blob:anim", stillUrl: "blob:still", kind: "scene", mime: "image/svg+xml" };
    const host = await mountScene(sceneTheme(null));
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:anim");
  });
});

describe("BackdropLayer video backdrops", () => {
  function videoTheme(hash = "e".repeat(64), origin: ThemeOrigin | null = null): ThemeSource {
    return {
      ...sourceFromDraft("custom-video", "Video", { canvas: "#1a1b26" }),
      backdrop: { assetHash: hash, kind: "video", mime: "video/mp4", blur: 12 },
      ...(origin !== null ? { origin } : {}),
    };
  }

  function mockMatchMedia(initialMatches: boolean): { setMatches: (next: boolean) => void } {
    let matches = initialMatches;
    const listeners = new Set<EventListenerOrEventListenerObject>();
    window.matchMedia = vi.fn(
      () =>
        ({
          get matches() {
            return matches;
          },
          media: "(prefers-reduced-motion: reduce)",
          onchange: null,
          addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
            listeners.add(cb);
          },
          removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
            listeners.delete(cb);
          },
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => true,
        }) as unknown as MediaQueryList,
    );
    return {
      setMatches: (next: boolean) => {
        matches = next;
        for (const cb of listeners) {
          if (typeof cb === "function") cb(new Event("change"));
          else cb.handleEvent(new Event("change"));
        }
      },
    };
  }

  it("renders a muted looping playsInline video and plays/pauses across motion, visibility, reduced motion, and origin gates", async () => {
    const media = mockMatchMedia(false);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mockAsset.current = { url: "blob:video-1", stillUrl: "blob:video-1", kind: "video", mime: "video/mp4" };

    applyBackdropMotion(true);
    applyTheme(deriveTheme(videoTheme()));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<BackdropLayer />);
    });

    const video = host.querySelector("video")!;
    expect(video).not.toBeNull();
    expect(video.muted).toBe(true);
    expect(video.defaultMuted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(video.getAttribute("preload")).toBe("auto");
    expect(playSpy).toHaveBeenCalled();

    // (a) backdropMotion false pauses; true resumes.
    playSpy.mockClear();
    pauseSpy.mockClear();
    await act(async () => applyBackdropMotion(false));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).not.toHaveBeenCalled();
    await act(async () => applyBackdropMotion(true));
    expect(playSpy).toHaveBeenCalledTimes(1);

    // (b) document.hidden true pauses; false resumes.
    playSpy.mockClear();
    pauseSpy.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).not.toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(playSpy).toHaveBeenCalledTimes(1);

    // (c) prefers-reduced-motion: reduce pauses; clearing resumes.
    playSpy.mockClear();
    pauseSpy.mockClear();
    await act(async () => media.setMatches(true));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).not.toHaveBeenCalled();
    await act(async () => media.setMatches(false));
    expect(playSpy).toHaveBeenCalledTimes(1);

    // (d) origin.animate === false pauses.
    playSpy.mockClear();
    pauseSpy.mockClear();
    await act(async () => applyTheme(deriveTheme(videoTheme("e".repeat(64), { ...ORIGIN, animate: false }))));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("gates applyBackdropChrome on loadeddata, clears on error even across motion toggles, and resets on URL swap", async () => {
    mockMatchMedia(false);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mockAsset.current = { url: "blob:video-a", stillUrl: "blob:video-a", kind: "video", mime: "video/mp4" };

    applyBackdropMotion(true);
    applyTheme(deriveTheme(videoTheme("a".repeat(64))));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<BackdropLayer />);
    });

    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(false);

    const firstVideo = host.querySelector("video")!;
    await act(async () => {
      firstVideo.dispatchEvent(new Event("loadeddata"));
    });
    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);

    await act(async () => {
      firstVideo.dispatchEvent(new Event("error"));
    });
    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(false);

    // Toggling motion after an error must not resurrect readiness.
    await act(async () => applyBackdropMotion(false));
    await act(async () => applyBackdropMotion(true));
    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(false);

    // Recover on a fresh video URL: readiness stays false until the new element fires loadeddata.
    mockAsset.current = { url: "blob:video-b", stillUrl: "blob:video-b", kind: "video", mime: "video/mp4" };
    await act(async () => applyTheme(deriveTheme(videoTheme("b".repeat(64)))));
    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(false);
    const secondVideo = host.querySelector("video")!;
    expect(secondVideo).not.toBe(firstVideo);
    await act(async () => {
      secondVideo.dispatchEvent(new Event("loadeddata"));
    });
    expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);
  });

  describe("double-buffered ping-pong playback (rVFC)", () => {
    type VfcEntry = { id: number; cb: VideoFrameRequestCallback };
    let nextVfcId = 1;
    let pendingByEl = new Map<HTMLVideoElement, Map<number, VfcEntry>>();
    let cancelCalls: Array<{ el: HTMLVideoElement; id: number }> = [];

    function installVfcMock(): void {
      nextVfcId = 1;
      pendingByEl = new Map();
      cancelCalls = [];
      Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", {
        configurable: true,
        writable: true,
        value: function (this: HTMLVideoElement, cb: VideoFrameRequestCallback): number {
          const id = nextVfcId++;
          let map = pendingByEl.get(this);
          if (!map) {
            map = new Map();
            pendingByEl.set(this, map);
          }
          map.set(id, { id, cb });
          return id;
        },
      });
      Object.defineProperty(HTMLVideoElement.prototype, "cancelVideoFrameCallback", {
        configurable: true,
        writable: true,
        value: function (this: HTMLVideoElement, id: number): void {
          cancelCalls.push({ el: this, id });
          pendingByEl.get(this)?.delete(id);
        },
      });
    }

    function uninstallVfcMock(): void {
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback;
    }

    function fireNextVfc(el: HTMLVideoElement, mediaTime: number): boolean {
      const map = pendingByEl.get(el);
      if (!map || map.size === 0) return false;
      const [first] = map.values();
      map.delete(first.id);
      first.cb(performance.now(), {
        presentationTime: 0,
        expectedDisplayTime: 0,
        width: 1920,
        height: 1080,
        mediaTime,
        presentedFrames: 1,
      });
      return true;
    }

    function setVideoProps(
      el: HTMLVideoElement,
      props: { duration?: number; readyState?: number; paused?: boolean; ended?: boolean; error?: MediaError | null },
    ): void {
      if (props.duration !== undefined) {
        Object.defineProperty(el, "duration", { configurable: true, get: () => props.duration });
      }
      if (props.readyState !== undefined) {
        Object.defineProperty(el, "readyState", { configurable: true, get: () => props.readyState });
      }
      if (props.paused !== undefined) {
        Object.defineProperty(el, "paused", { configurable: true, get: () => props.paused });
      }
      if (props.ended !== undefined) {
        Object.defineProperty(el, "ended", { configurable: true, get: () => props.ended });
      }
      if (props.error !== undefined) {
        Object.defineProperty(el, "error", { configurable: true, get: () => props.error });
      }
    }

    afterEach(() => {
      uninstallVfcMock();
    });

    it("hands off imperatively between slots without React re-renders and cycles back", async () => {
      installVfcMock();
      mockMatchMedia(false);
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
      const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      mockAsset.current = { url: "blob:video-pp", stillUrl: "blob:video-pp", kind: "video", mime: "video/mp4" };

      applyBackdropMotion(true);
      applyTheme(deriveTheme(videoTheme("1".repeat(64))));
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<BackdropLayer />);
      });

      const videos = Array.from(host.querySelectorAll("video"));
      expect(videos).toHaveLength(2);
      const [slot0, slot1] = videos;
      expect(slot0.dataset.backdropSlot).toBe("0");
      expect(slot1.dataset.backdropSlot).toBe("1");
      expect(slot0.style.zIndex).toBe("2");
      expect(slot0.dataset.active).toBe("true");
      expect(slot1.style.zIndex).toBe("1");
      expect(slot1.dataset.active).toBe("false");
      expect(slot0.loop).toBe(false);
      expect(slot1.loop).toBe(false);

      setVideoProps(slot0, { duration: 4.0, readyState: 4, paused: false });
      setVideoProps(slot1, { duration: 4.0, readyState: 4, paused: true });

      await act(async () => {
        slot0.dispatchEvent(new Event("loadeddata"));
      });
      expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);
      const chromeCallsBeforeSwap = applyBackdropChromeMock.mock.calls.length;

      playSpy.mockClear();
      pauseSpy.mockClear();

      // Mid-clip frame keeps slot 0 active and re-arms.
      expect(fireNextVfc(slot0, 2.0)).toBe(true);
      expect(playSpy).not.toHaveBeenCalled();
      expect(slot0.dataset.active).toBe("true");

      // Within 0.12 s lead window: starts standby slot 1 at t=0.
      slot1.currentTime = 1.5;
      expect(fireNextVfc(slot0, 3.9)).toBe(true);
      expect(slot1.currentTime).toBe(0);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy.mock.instances[0]).toBe(slot1);
      // Still showing slot 0 until standby's first frame actually presents.
      expect(slot0.dataset.active).toBe("true");
      expect(slot0.style.zIndex).toBe("2");

      // Standby presents frame 0: imperative swap, pause immediately, defer pre-cue seek off startup window.
      vi.useFakeTimers();
      try {
        slot0.currentTime = 3.96;
        expect(fireNextVfc(slot1, 0.0)).toBe(true);
        expect(slot1.style.zIndex).toBe("2");
        expect(slot1.dataset.active).toBe("true");
        expect(slot0.style.zIndex).toBe("1");
        expect(slot0.dataset.active).toBe("false");
        expect(pauseSpy).toHaveBeenCalledTimes(1);
        expect(pauseSpy.mock.instances[0]).toBe(slot0);
        expect(slot0.currentTime).toBe(3.96);
        vi.advanceTimersByTime(400);
        expect(slot0.currentTime).toBe(0);
        expect(applyBackdropChromeMock.mock.calls.length).toBe(chromeCallsBeforeSwap);

        // Second wrap hands back from slot 1 to slot 0.
        playSpy.mockClear();
        pauseSpy.mockClear();
        slot1.currentTime = 3.91;
        expect(fireNextVfc(slot1, 3.91)).toBe(true);
        expect(playSpy).toHaveBeenCalledTimes(1);
        expect(playSpy.mock.instances[0]).toBe(slot0);
        expect(fireNextVfc(slot0, 0.0)).toBe(true);
        expect(slot0.style.zIndex).toBe("2");
        expect(slot0.dataset.active).toBe("true");
        expect(slot1.style.zIndex).toBe("1");
        expect(slot1.dataset.active).toBe("false");
        expect(pauseSpy).toHaveBeenCalledTimes(1);
        expect(pauseSpy.mock.instances[0]).toBe(slot1);
        vi.advanceTimersByTime(400);
        expect(slot1.currentTime).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("falls back to native loop on clips shorter than 0.5 s or with non-finite duration", async () => {
      installVfcMock();
      mockMatchMedia(false);
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      mockAsset.current = { url: "blob:video-short", stillUrl: "blob:video-short", kind: "video", mime: "video/mp4" };

      applyBackdropMotion(true);
      applyTheme(deriveTheme(videoTheme("2".repeat(64))));
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<BackdropLayer />);
      });

      const [slot0, slot1] = Array.from(host.querySelectorAll("video"));
      setVideoProps(slot0, { duration: 0.3, readyState: 4 });
      setVideoProps(slot1, { duration: 0.3, readyState: 4 });
      playSpy.mockClear();

      expect(fireNextVfc(slot0, 0.25)).toBe(true);
      expect(slot0.loop).toBe(true);
      expect(playSpy).not.toHaveBeenCalled();
      expect(pendingByEl.get(slot0)?.size ?? 0).toBe(0);
      expect(pendingByEl.get(slot1)?.size ?? 0).toBe(0);
    });

    it("falls back to native loop without losing readiness when standby errors or rejects play", async () => {
      installVfcMock();
      mockMatchMedia(false);
      let rejectStandby = false;
      vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
        if (rejectStandby && this.dataset.backdropSlot === "1") {
          return Promise.reject(new Error("autoplay blocked"));
        }
        return Promise.resolve();
      });
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      mockAsset.current = { url: "blob:video-fb", stillUrl: "blob:video-fb", kind: "video", mime: "video/mp4" };

      applyBackdropMotion(true);
      applyTheme(deriveTheme(videoTheme("3".repeat(64))));
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<BackdropLayer />);
      });

      const [slot0, slot1] = Array.from(host.querySelectorAll("video"));
      setVideoProps(slot0, { duration: 4.0, readyState: 4, paused: false, ended: false });
      setVideoProps(slot1, { duration: 4.0, readyState: 4, paused: true });

      await act(async () => {
        slot0.dispatchEvent(new Event("loadeddata"));
      });
      expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);

      // Standby play() rejection degrades slot 0 to native loop and keeps ready true.
      rejectStandby = true;
      expect(fireNextVfc(slot0, 3.92)).toBe(true);
      await act(async () => {
        await Promise.resolve();
      });
      expect(slot0.loop).toBe(true);
      expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);
      expect(pendingByEl.get(slot1)?.size ?? 0).toBe(0);

      // Fresh URL to test standby error event degradation.
      rejectStandby = false;
      mockAsset.current = { url: "blob:video-err", stillUrl: "blob:video-err", kind: "video", mime: "video/mp4" };
      await act(async () => applyTheme(deriveTheme(videoTheme("4".repeat(64)))));
      const [s0, s1] = Array.from(host.querySelectorAll("video"));
      setVideoProps(s0, { duration: 4.0, readyState: 4 });
      setVideoProps(s1, { duration: 4.0, readyState: 4 });
      await act(async () => {
        s0.dispatchEvent(new Event("loadeddata"));
      });
      expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);

      await act(async () => {
        s1.dispatchEvent(new Event("error"));
      });
      expect(s0.loop).toBe(true);
      expect(applyBackdropChromeMock.mock.calls.at(-1)?.[1]).toBe(true);
      expect(pendingByEl.get(s0)?.size ?? 0).toBe(0);
    });

    it("recovers via the ended safety net if active reaches EOF before standby presents", async () => {
      installVfcMock();
      mockMatchMedia(false);
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
      const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      mockAsset.current = { url: "blob:video-eof", stillUrl: "blob:video-eof", kind: "video", mime: "video/mp4" };

      applyBackdropMotion(true);
      applyTheme(deriveTheme(videoTheme("5".repeat(64))));
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<BackdropLayer />);
      });

      const [slot0, slot1] = Array.from(host.querySelectorAll("video"));
      setVideoProps(slot0, { duration: 4.0, readyState: 4, paused: false });
      setVideoProps(slot1, { duration: 4.0, readyState: 4, paused: false });

      // Enter handoff window: standby starts, pending rVFC registered.
      expect(fireNextVfc(slot0, 3.92)).toBe(true);
      expect(pendingByEl.get(slot1)?.size).toBe(1);
      playSpy.mockClear();
      pauseSpy.mockClear();
      slot0.currentTime = 4.0;
      slot1.currentTime = 0.04;

      // Active hits ended before standby presents frame 0.
      slot0.dispatchEvent(new Event("ended"));
      expect(pendingByEl.get(slot1)?.size ?? 0).toBe(0);
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(pauseSpy.mock.instances[0]).toBe(slot1);
      expect(slot1.currentTime).toBe(0);
      expect(slot0.currentTime).toBe(0);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy.mock.instances[0]).toBe(slot0);
      expect(pendingByEl.get(slot0)?.size).toBe(1);
    });

    it("cancels both rVFC handles and pauses/resets standby when motion turns off mid-handoff", async () => {
      installVfcMock();
      mockMatchMedia(false);
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
      const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      mockAsset.current = { url: "blob:video-pause", stillUrl: "blob:video-pause", kind: "video", mime: "video/mp4" };

      applyBackdropMotion(true);
      applyTheme(deriveTheme(videoTheme("6".repeat(64))));
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<BackdropLayer />);
      });

      const [slot0, slot1] = Array.from(host.querySelectorAll("video"));
      setVideoProps(slot0, { duration: 4.0, readyState: 4, paused: false });
      setVideoProps(slot1, { duration: 4.0, readyState: 4, paused: false });

      // Start handoff so standby has a pending rVFC and nonzero currentTime.
      expect(fireNextVfc(slot0, 3.92)).toBe(true);
      slot1.currentTime = 0.08;
      expect(pendingByEl.get(slot1)?.size).toBe(1);

      playSpy.mockClear();
      pauseSpy.mockClear();
      cancelCalls = [];

      await act(async () => applyBackdropMotion(false));
      expect(cancelCalls.some((c) => c.el === slot1)).toBe(true);
      expect(pendingByEl.get(slot0)?.size ?? 0).toBe(0);
      expect(pendingByEl.get(slot1)?.size ?? 0).toBe(0);
      expect(pauseSpy).toHaveBeenCalledTimes(2);
      expect(slot1.currentTime).toBe(0);
      expect(playSpy).not.toHaveBeenCalled();
    });
  });
});

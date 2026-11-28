import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { BACKDROP_SCENE_FRAME_NAME } from "@omp-ui/core/theme-backdrop";
import { applyBackdropChrome, loadBackdropAsset, useDraftBackdropAsset, type BackdropAsset } from "../lib/backdrop";
import { useBackdropMotion } from "../lib/backdrop-motion";
import { currentThemePreview, useTheme } from "../lib/themes";

/**
 * The theme's backdrop, painted once under the whole app (issue #1168,
 * ADR-0094). Images and still scenes render through `<img>` (so a scene runs no
 * script and loads no subresource); animated scenes render in a sandboxed
 * `<iframe>`; video loops render through double-buffered ping-pong `<video>`
 * slots (#1412) with automatic native `loop` fallback; blurred once here so no
 * plane above needs a filter; never dimmed, so it shows as authored (#1187).
 * Scenes and videos animate only while motion is on, the window is visible,
 * the system does not ask for reduced motion, and `origin.animate !== false`.
 */

const VIDEO_HANDOFF_LEAD_S = 0.12;
const VIDEO_MIN_PINGPONG_DURATION_S = 0.5;
const VIDEO_STANDBY_PRECUE_DELAY_MS = 400;

function cancelSlotVfc(
  slots: [HTMLVideoElement | null, HTMLVideoElement | null],
  ids: [number | null, number | null],
  idx: 0 | 1,
): void {
  const id = ids[idx];
  if (id === null) return;
  ids[idx] = null;
  const el = slots[idx];
  if (el !== null && typeof el.cancelVideoFrameCallback === "function") {
    el.cancelVideoFrameCallback(id);
  }
}

interface BackdropVideoProps {
  url: string;
  animate: boolean;
  ready: boolean;
  onReady: () => void;
  onError: () => void;
}

function BackdropVideo({ url, animate, ready, onReady, onError }: BackdropVideoProps): ReactElement {
  const supportsVfc =
    typeof HTMLVideoElement !== "undefined" &&
    typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function";
  const slotRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const activeIdxRef = useRef<0 | 1>(0);
  const handoffRef = useRef<boolean>(false);
  const fallbackLoopRef = useRef<boolean>(false);
  const vfcIdsRef = useRef<[number | null, number | null]>([null, null]);
  const resetTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!supportsVfc) return;
    const [slot0, slot1] = slotRefs.current;
    if (slot0 !== null) {
      slot0.style.zIndex = "2";
      slot0.dataset.active = "true";
    }
    if (slot1 !== null) {
      slot1.style.zIndex = "1";
      slot1.dataset.active = "false";
    }
  }, [supportsVfc]);

  useEffect(() => {
    let disposed = false;
    const cancelAll = (): void => {
      cancelSlotVfc(slotRefs.current, vfcIdsRef.current, 0);
      cancelSlotVfc(slotRefs.current, vfcIdsRef.current, 1);
    };
    const clearResetTimer = (): void => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };

    for (const el of slotRefs.current) {
      if (el !== null) {
        el.muted = true;
        el.defaultMuted = true;
      }
    }

    cancelAll();
    clearResetTimer();
    handoffRef.current = false;

    const active = slotRefs.current[activeIdxRef.current];
    if (active === null) return;

    if (!animate) {
      active.pause();
      if (supportsVfc) {
        const standby = slotRefs.current[(1 - activeIdxRef.current) as 0 | 1];
        if (standby !== null) {
          if (!standby.paused) {
            standby.pause();
          }
          if (standby.readyState >= 1 && standby.currentTime !== 0) {
            standby.currentTime = 0;
          }
        }
      }
      return;
    }

    if (!supportsVfc || fallbackLoopRef.current) {
      active.loop = true;
      void active.play()?.catch(() => {});
      return () => {
        disposed = true;
        clearResetTimer();
        cancelAll();
        handoffRef.current = false;
      };
    }

    const fallbackToNativeLoop = (el: HTMLVideoElement): void => {
      fallbackLoopRef.current = true;
      handoffRef.current = false;
      cancelAll();
      el.loop = true;
    };

    const watchActive = (idx: 0 | 1): void => {
      if (disposed || fallbackLoopRef.current || idx !== activeIdxRef.current) return;
      const v = slotRefs.current[idx];
      if (v === null) return;

      vfcIdsRef.current[idx] = v.requestVideoFrameCallback((_now, meta) => {
        vfcIdsRef.current[idx] = null;
        if (disposed || fallbackLoopRef.current || idx !== activeIdxRef.current) return;

        const dur = v.duration;
        if (!Number.isFinite(dur) || dur < VIDEO_MIN_PINGPONG_DURATION_S) {
          fallbackToNativeLoop(v);
          return;
        }

        const remaining = dur - meta.mediaTime;
        if (!handoffRef.current && remaining <= VIDEO_HANDOFF_LEAD_S) {
          const nextIdx = (1 - idx) as 0 | 1;
          const standby = slotRefs.current[nextIdx];
          if (standby === null || standby.error != null || standby.readyState < 2) {
            fallbackToNativeLoop(v);
            return;
          }

          handoffRef.current = true;
          if (standby.currentTime !== 0) {
            standby.currentTime = 0;
          }

          vfcIdsRef.current[nextIdx] = standby.requestVideoFrameCallback(() => {
            vfcIdsRef.current[nextIdx] = null;
            if (disposed || !handoffRef.current) return;

            activeIdxRef.current = nextIdx;
            handoffRef.current = false;
            standby.style.zIndex = "2";
            standby.dataset.active = "true";
            v.style.zIndex = "1";
            v.dataset.active = "false";

            v.pause();
            clearResetTimer();
            const delayMs = Math.min(
              VIDEO_STANDBY_PRECUE_DELAY_MS,
              Math.max(0, Math.floor((dur - VIDEO_HANDOFF_LEAD_S) * 250)),
            );
            resetTimerRef.current = window.setTimeout(() => {
              resetTimerRef.current = null;
              if (disposed || activeIdxRef.current === idx) return;
              if (v.readyState >= 1 && v.currentTime !== 0) {
                v.currentTime = 0;
              }
            }, delayMs);
            watchActive(nextIdx);
          });

          const playPromise = standby.play();
          if (playPromise !== undefined) {
            void playPromise.catch(() => {
              if (disposed) return;
              cancelSlotVfc(slotRefs.current, vfcIdsRef.current, nextIdx);
              handoffRef.current = false;
              fallbackLoopRef.current = true;
              if (!standby.paused) {
                standby.pause();
              }
              v.loop = true;
              if (v.ended) {
                if (v.readyState >= 1) v.currentTime = 0;
                void v.play()?.catch(() => {});
              }
            });
          }
          return;
        }

        watchActive(idx);
      });
    };

    active.loop = false;

    const handleEnded = (slotIdx: 0 | 1): void => {
      if (disposed || slotIdx !== activeIdxRef.current) return;
      const currentActive = slotRefs.current[slotIdx];
      if (currentActive === null) return;
      const standbyIdx = (1 - slotIdx) as 0 | 1;
      cancelSlotVfc(slotRefs.current, vfcIdsRef.current, standbyIdx);
      const standby = slotRefs.current[standbyIdx];
      if (standby !== null && !standby.paused) {
        standby.pause();
        if (standby.readyState >= 1 && standby.currentTime !== 0) {
          standby.currentTime = 0;
        }
      }
      handoffRef.current = false;
      if (currentActive.readyState >= 1) {
        currentActive.currentTime = 0;
      }
      void currentActive.play()?.catch(() => {});
      if (!fallbackLoopRef.current) {
        watchActive(slotIdx);
      }
    };

    const onEnded0 = () => handleEnded(0);
    const onEnded1 = () => handleEnded(1);
    const [slot0, slot1] = slotRefs.current;
    slot0?.addEventListener("ended", onEnded0);
    slot1?.addEventListener("ended", onEnded1);

    void active.play()?.catch(() => {});
    watchActive(activeIdxRef.current);

    return () => {
      disposed = true;
      clearResetTimer();
      slot0?.removeEventListener("ended", onEnded0);
      slot1?.removeEventListener("ended", onEnded1);
      cancelAll();
      handoffRef.current = false;
    };
  }, [url, animate, ready, supportsVfc]);

  const handleSlotError = (idx: 0 | 1): void => {
    if (idx === activeIdxRef.current) {
      onError();
      return;
    }
    fallbackLoopRef.current = true;
    handoffRef.current = false;
    cancelSlotVfc(slotRefs.current, vfcIdsRef.current, 0);
    cancelSlotVfc(slotRefs.current, vfcIdsRef.current, 1);
    const active = slotRefs.current[activeIdxRef.current];
    if (active !== null) {
      active.loop = true;
      if (animate && active.ended) {
        if (active.readyState >= 1) active.currentTime = 0;
        void active.play()?.catch(() => {});
      }
    }
  };

  if (!supportsVfc) {
    return (
      <video
        ref={(el) => {
          slotRefs.current[0] = el;
        }}
        src={url}
        muted
        loop
        playsInline
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        tabIndex={-1}
        aria-hidden
        onLoadedData={onReady}
        onError={onError}
      />
    );
  }

  return (
    <>
      <video
        ref={(el) => {
          slotRefs.current[0] = el;
        }}
        data-backdrop-slot="0"
        src={url}
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        tabIndex={-1}
        aria-hidden
        onLoadedData={onReady}
        onError={() => handleSlotError(0)}
      />
      <video
        ref={(el) => {
          slotRefs.current[1] = el;
        }}
        data-backdrop-slot="1"
        src={url}
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        tabIndex={-1}
        aria-hidden
        onError={() => handleSlotError(1)}
      />
    </>
  );
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", cb);
  return () => query.removeEventListener("change", cb);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION).matches
    : false;
}

function subscribeVisibility(cb: () => void): () => void {
  document.addEventListener("visibilitychange", cb);
  return () => document.removeEventListener("visibilitychange", cb);
}

export const BackdropLayer = memo(function BackdropLayer(): ReactElement | null {
  const theme = useTheme();
  const motion = useBackdropMotion();
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion);
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const draftAsset = useDraftBackdropAsset();
  // The editor's draft asset belongs to the theme it previews, never to another one.
  const draft = draftAsset !== null && currentThemePreview() === theme ? draftAsset : null;

  const hash = theme.backdrop?.assetHash ?? null;
  // The loaded asset, tagged with the hash it belongs to so a stale one is never shown.
  const [loaded, setLoaded] = useState<{ hash: string; asset: BackdropAsset } | null>(null);
  useEffect(() => {
    if (hash === null || draft !== null) return;
    let live = true;
    loadBackdropAsset(hash).then(
      (asset) => {
        if (live) setLoaded({ hash, asset });
      },
      () => {
        // Unavailable (lite host, pruned asset): no backdrop, today's paint.
        if (live) setLoaded(null);
      },
    );
    return () => {
      live = false;
    };
  }, [hash, draft]);

  const asset = theme.backdrop === null
    ? null
    : draft ?? (loaded !== null && loaded.hash === hash ? loaded.asset : null);

  // An installed repository theme's scene stays still until the user allows it (#1178).
  const animate =
    asset !== null &&
    (asset.kind === "scene" || asset.kind === "video") &&
    motion &&
    !reducedMotion &&
    !hidden &&
    theme.origin?.animate !== false;
  const src = asset === null ? null : asset.kind === "video" ? asset.url : animate ? asset.url : asset.stillUrl;

  // Ready once this exact media URL has decoded; the floors and the transparent
  // stage are written only then, so a failed load leaves today's paint.
  const [readySrc, setReadySrc] = useState<string | null>(null);
  const ready =
    src !== null &&
    readySrc !== null &&
    (asset?.kind === "video"
      ? readySrc === asset.url
      : readySrc === asset?.url || readySrc === asset?.stillUrl);

  useEffect(() => {
    applyBackdropChrome(theme, ready);
  }, [theme, ready]);
  useEffect(() => () => applyBackdropChrome(theme, false), [theme]);

  if (src === null || asset === null) return null;
  const useSceneFrame = asset.kind === "scene" && animate && asset.sceneFrameDoc !== undefined;
  return (
    <div aria-hidden className="backdrop-layer">
      {asset.kind === "video" ? (
        <BackdropVideo
          key={asset.url}
          url={asset.url}
          animate={animate}
          ready={ready}
          onReady={() => setReadySrc(asset.url)}
          onError={() => setReadySrc(null)}
        />
      ) : useSceneFrame ? (
        <iframe
          key={asset.url}
          name={BACKDROP_SCENE_FRAME_NAME}
          title=""
          aria-hidden
          tabIndex={-1}
          sandbox=""
          srcDoc={asset.sceneFrameDoc}
          onLoad={() => setReadySrc(asset.url)}
          onError={() => setReadySrc(null)}
        />
      ) : (
        <img
          alt=""
          draggable={false}
          src={src}
          onLoad={() => setReadySrc(src)}
          onError={() => setReadySrc(null)}
        />
      )}
    </div>
  );
});

import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { useBackdropMotion } from "./backdrop-motion";
import { base64ToBytes } from "./clipboard-image";

/**
 * Shared preview-media runtime helpers (#1756/#1757): base64 → Blob URL,
 * motion/visibility gates, and WebCodecs still-frame decoding for animated
 * raster images. Preview components own every URL they create and revoke it
 * on cleanup or replacement.
 */

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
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
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", cb);
  return () => document.removeEventListener("visibilitychange", cb);
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/** Decodes bare base64 and immediately creates an owned object URL. */
export function createBlobPreview(
  dataBase64: string,
  mime: string,
): { blob: Blob; url: string } {
  const bytes = base64ToBytes(dataBase64);
  const blob = new Blob([bytes as BlobPart], { type: mime });
  return { blob, url: URL.createObjectURL(blob) };
}

/** Revokes an owned object URL; a no-op for undefined and never throws. */
export function revokeBlobUrl(url: string | undefined): void {
  if (url === undefined) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Already revoked or URL APIs unavailable.
  }
}

/** Preview motion allowed only when backdrop motion is on, page visible, and the OS is not reduced-motion. */
export function useMotionAllowed(): boolean {
  const motion = useBackdropMotion();
  const reduced = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion);
  const hidden = useSyncExternalStore(subscribeVisibility, pageHidden);
  return motion && !reduced && !hidden;
}

/** Pauses a native media element while `active` is false or the document is hidden. Never plays it. */
export function usePauseWhenHidden(
  mediaRef: RefObject<HTMLMediaElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    const media = mediaRef.current;
    if (media === null) return;
    const mustPause = (): boolean => !active || pageHidden();
    const pauseNow = (): void => {
      const current = mediaRef.current;
      if (current !== null && mustPause() && !current.paused) current.pause();
    };
    pauseNow();
    const onVisibility = (): void => {
      if (pageHidden()) pauseNow();
    };
    const onPlay = (): void => {
      if (mustPause()) pauseNow();
    };
    media.addEventListener("play", onPlay);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      media.removeEventListener("play", onPlay);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [active, mediaRef]);
}

/**
 * Decodes a still first frame via WebCodecs ImageDecoder and returns an owned
 * PNG object URL, or null when unavailable/unsupported/malformed. The caller
 * revokes the returned URL.
 */
export async function decodeStillFrame(blob: Blob, mime: string): Promise<string | null> {
  if (typeof ImageDecoder === "undefined" || typeof OffscreenCanvas === "undefined") {
    return null;
  }
  let decoder: ImageDecoder | null = null;
  let frame: VideoFrame | null = null;
  try {
    if (typeof ImageDecoder.isTypeSupported !== "function") return null;
    if (!(await ImageDecoder.isTypeSupported(mime))) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    decoder = new ImageDecoder({ data: bytes, type: mime });
    const decoded = await decoder.decode({ frameIndex: 0 });
    frame = decoded.image;
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    if (!width || !height) return null;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (context === null) return null;
    context.drawImage(frame, 0, 0, width, height);
    const stillBlob = await canvas.convertToBlob({ type: "image/png" });
    return URL.createObjectURL(stillBlob);
  } catch {
    return null;
  } finally {
    try {
      frame?.close();
    } catch {
      // Ignore close failures.
    }
    try {
      decoder?.close();
    } catch {
      // Ignore close failures.
    }
  }
}


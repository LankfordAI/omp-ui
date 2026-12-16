import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { decodeStillFrame, revokeBlobUrl, useMotionAllowed } from "../../lib/preview-media";

export interface ImagePreviewProps {
  url: string;
  blob: Blob;
  mime: string;
  animated: boolean;
  alt: string;
  fit: "fit" | "actual";
  onDimensions?: (dims: { width: number; height: number }) => void;
}

/**
 * Shared inert raster-image preview. Transparent images sit over the
 * checkerboard stage; animated sources render a decoded still frame whenever
 * motion is disallowed and never load the animated blob URL into an img.
 */
export function ImagePreview({
  url,
  blob,
  mime,
  animated,
  alt,
  fit,
  onDimensions,
}: ImagePreviewProps) {
  const allowed = useMotionAllowed();
  const [error, setError] = useState(false);
  const [stillUrl, setStillUrl] = useState<string | null>(null);
  const ownedStillRef = useRef<string | null>(null);
  const pausedStill = animated && !allowed;
  const displayUrl = pausedStill ? stillUrl : url;

  useEffect(() => {
    setError(false);
  }, [displayUrl, url]);

  useEffect(() => {
    let cancelled = false;
    const release = (): void => {
      if (ownedStillRef.current !== null) {
        revokeBlobUrl(ownedStillRef.current);
        ownedStillRef.current = null;
      }
      setStillUrl(null);
    };
    if (!pausedStill) {
      release();
      return;
    }
    release();
    void decodeStillFrame(blob, mime).then((url) => {
      if (cancelled) {
        revokeBlobUrl(url ?? undefined);
        return;
      }
      if (url !== null) {
        ownedStillRef.current = url;
        setStillUrl(url);
      }
    });
    return () => {
      cancelled = true;
      if (ownedStillRef.current !== null) {
        revokeBlobUrl(ownedStillRef.current);
        ownedStillRef.current = null;
      }
    };
  }, [blob, mime, pausedStill]);

  return (
    <div
      className={cn(
        "preview-checker flex",
        fit === "fit"
          ? "preview-media-center h-full min-h-full min-w-full"
          : "w-max min-h-full min-w-full items-start justify-start",
      )}
      data-image-fit={fit}
    >
      {error ? (
        <div
          role="alert"
          className="flex h-full w-full items-center justify-center px-4 py-3 text-center text-xs text-ink-dim"
        >
          Cannot decode this image.
        </div>
      ) : displayUrl !== null ? (
        <img
          src={displayUrl}
          alt={alt}
          draggable={false}
          className={fit === "fit" ? "preview-media-fill" : undefined}
          onLoad={(event) => {
            const img = event.currentTarget;
            onDimensions?.({ width: img.naturalWidth, height: img.naturalHeight });
          }}
          onError={() => setError(true)}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center px-4 py-3 text-center text-xs text-ink-dim">
          Animated image paused while motion is off.
        </div>
      )}
    </div>
  );
}


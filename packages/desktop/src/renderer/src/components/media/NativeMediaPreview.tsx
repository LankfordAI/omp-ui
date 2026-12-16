import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { usePauseWhenHidden } from "../../lib/preview-media";

export interface NativeMediaPreviewProps {
  kind: "video" | "audio";
  url: string;
  mime: string;
  active: boolean;
  onDuration?: (seconds: number) => void;
}

/**
 * Native `<video controls>` / `<audio controls>` with preload="metadata" and
 * no autoplay or programmatic play. Pauses while hidden or inactive and swaps
 * undecodable media for the explicit codec message.
 */
export function NativeMediaPreview({
  kind,
  url,
  mime,
  active,
  onDuration,
}: NativeMediaPreviewProps) {
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setError(false);
  }, [url]);

  usePauseWhenHidden(mediaRef, active && !error);

  const handleLoadedMetadata = (event: SyntheticEvent<HTMLMediaElement>): void => {
    const duration = event.currentTarget.duration;
    if (Number.isFinite(duration)) onDuration?.(duration);
  };

  return (
    <div
      data-media-kind={kind}
      data-media-mime={mime}
      className={
        kind === "video"
          ? "preview-media-center h-full w-full overflow-hidden border border-line bg-sunken"
          : "preview-media-center w-full border border-line bg-sunken px-3 py-4"
      }
    >
      {error ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-1 px-4 py-3 text-center text-xs"
        >
          <p className="font-medium text-ink-mid">
            {kind === "video" ? "Cannot decode this video." : "Cannot decode this audio."}
          </p>
          <p className="text-ink-faint">
            This Chromium build does not support this file's encoding.
          </p>
        </div>
      ) : kind === "video" ? (
        <video
          ref={(element) => {
            mediaRef.current = element;
          }}
          src={url}
          controls
          preload="metadata"
          className="h-full w-full object-contain"
          onLoadedMetadata={handleLoadedMetadata}
          onError={() => setError(true)}
        />
      ) : (
        <audio
          ref={(element) => {
            mediaRef.current = element;
          }}
          src={url}
          controls
          preload="metadata"
          className="w-full"
          onLoadedMetadata={handleLoadedMetadata}
          onError={() => setError(true)}
        />
      )}
    </div>
  );
}

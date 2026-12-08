import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImageAttachment } from "@omp-ui/core/types";
import { hasClipboardImage, readClipboardImages } from "../lib/clipboard-image";

export interface PastedFieldImage {
  id: string;
  previewSrc: string;
  mimeType: string;
  path: string | null;
  status: "saving" | "ready" | "error";
  error?: string;
}

export type AttachImageFn = (image: ImageAttachment) => Promise<string>;

/**
 * Formats a text field's value together with any ready pasted images as
 * `[Attached image: <path>]` lines so the upstream RPC wire contract
 * (`{ data }` / `{ answers }`) delivers materialized scratch paths.
 */
export function composeTextWithImages(
  text: string,
  images: readonly PastedFieldImage[] | undefined,
): string {
  const readyPaths = (images ?? [])
    .filter((img): img is PastedFieldImage & { path: string } => img.status === "ready" && img.path !== null)
    .map(img => `[Attached image: ${img.path}]`);
  if (readyPaths.length === 0) return text;
  const suffix = readyPaths.join("\n");
  return text.trim() === "" ? suffix : `${text}\n${suffix}`;
}

export function hasReadyImages(images: readonly PastedFieldImage[] | undefined): boolean {
  return (images ?? []).some(img => img.status === "ready" && img.path !== null);
}

/**
 * Manages pasted image attachments across keyed fields inside `FormHtmlCard`
 * or `AskFormCard`. Materializes each pasted image eagerly via `onAttachImage`
 * and tracks per-field notices and pending uploads.
 */
export function useFieldImagePaste(onAttachImage?: AttachImageFn) {
  const [imagesByField, setImagesByField] = useState<Record<string, PastedFieldImage[]>>({});
  const [noticesByField, setNoticesByField] = useState<Record<string, string>>({});
  const nextId = useRef(1);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const hasPendingUploads = useMemo(
    () => Object.values(imagesByField).some(list => list.some(img => img.status === "saving")),
    [imagesByField],
  );

  const removeImage = useCallback((fieldKey: string, imageId: string) => {
    setImagesByField(prev => {
      const list = prev[fieldKey];
      if (!list) return prev;
      const next = list.filter(img => img.id !== imageId);
      if (next.length === 0) {
        const copy = { ...prev };
        delete copy[fieldKey];
        return copy;
      }
      return { ...prev, [fieldKey]: next };
    });
  }, []);

  const removeLastImage = useCallback((fieldKey: string) => {
    setImagesByField(prev => {
      const list = prev[fieldKey];
      if (!list || list.length === 0) return prev;
      const next = list.slice(0, -1);
      if (next.length === 0) {
        const copy = { ...prev };
        delete copy[fieldKey];
        return copy;
      }
      return { ...prev, [fieldKey]: next };
    });
  }, []);

  const handlePaste = useCallback(
    (fieldKey: string, e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>, onImageAccepted?: () => void) => {
      if (!onAttachImage) return;
      if (!hasClipboardImage(e.clipboardData)) return;
      e.preventDefault();
      const dt = e.clipboardData;

      void (async () => {
        const { images, rejected } = await readClipboardImages(dt);
        if (!mounted.current) return;
        if (rejected.length > 0) {
          setNoticesByField(prev => ({ ...prev, [fieldKey]: rejected.join(" ") }));
        } else {
          setNoticesByField(prev => {
            if (!Object.prototype.hasOwnProperty.call(prev, fieldKey)) return prev;
            const copy = { ...prev };
            delete copy[fieldKey];
            return copy;
          });
        }
        if (images.length === 0) return;

        const entries: { id: string; image: ImageAttachment; record: PastedFieldImage }[] = images.map(image => {
          const id = `ask-img-${nextId.current++}`;
          return {
            id,
            image,
            record: {
              id,
              previewSrc: `data:${image.mimeType};base64,${image.data}`,
              mimeType: image.mimeType,
              path: null,
              status: "saving",
            },
          };
        });

        setImagesByField(prev => ({
          ...prev,
          [fieldKey]: [...(prev[fieldKey] ?? []), ...entries.map(item => item.record)],
        }));
        onImageAccepted?.();

        await Promise.all(
          entries.map(async ({ id, image }) => {
            try {
              const path = await onAttachImage(image);
              if (!mounted.current) return;
              setImagesByField(prev => {
                const list = prev[fieldKey];
                if (!list) return prev;
                return {
                  ...prev,
                  [fieldKey]: list.map(img =>
                    img.id === id ? { ...img, path, status: "ready" as const } : img,
                  ),
                };
              });
            } catch (err) {
              if (!mounted.current) return;
              const message = err instanceof Error ? err.message : "Could not attach image.";
              setImagesByField(prev => {
                const list = prev[fieldKey];
                if (!list) return prev;
                return {
                  ...prev,
                  [fieldKey]: list.map(img =>
                    img.id === id ? { ...img, status: "error" as const, error: message } : img,
                  ),
                };
              });
            }
          }),
        );
      })();
    },
    [onAttachImage],
  );

  const handleBackspaceOnEmpty = useCallback(
    (fieldKey: string, currentValue: string, e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key !== "Backspace" || currentValue !== "") return;
      const list = imagesByField[fieldKey];
      if (!list || list.length === 0) return;
      e.preventDefault();
      removeLastImage(fieldKey);
    },
    [imagesByField, removeLastImage],
  );

  return {
    imagesByField,
    noticesByField,
    hasPendingUploads,
    handlePaste,
    handleBackspaceOnEmpty,
    removeImage,
  };
}

/**
 * Compact removable thumbnail chips for images pasted into an ask answer field.
 */
export function AskImageChips({
  images,
  notice,
  onRemove,
}: {
  images: readonly PastedFieldImage[] | undefined;
  notice?: string;
  onRemove: (id: string) => void;
}) {
  const list = images ?? [];
  if (list.length === 0 && !notice) return null;

  return (
    <div className="mt-1.5 space-y-1">
      {list.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {list.map(img => (
            <span
              key={img.id}
              data-ask-image-chip
              data-status={img.status}
              className={
                img.status === "error"
                  ? "inline-flex items-center gap-1.5 rounded-md border border-rose-dim bg-rose-wash px-1.5 py-1 text-xs text-rose"
                  : "inline-flex items-center gap-1.5 rounded-md border border-line bg-void px-1.5 py-1 text-xs text-ink-mid"
              }
            >
              <img
                src={img.previewSrc}
                alt="Pasted image"
                className="size-6 rounded object-cover"
              />
              {img.status === "saving" && <span className="text-[11px] text-ink-faint">Saving…</span>}
              {img.status === "error" && (
                <span className="max-w-40 truncate text-[11px] text-rose" title={img.error}>
                  {img.error || "Attach failed"}
                </span>
              )}
              <button
                type="button"
                aria-label="Remove pasted image"
                onClick={() => onRemove(img.id)}
                className="ml-0.5 rounded px-1 text-xs text-ink-faint transition-colors hover:bg-hover hover:text-ink"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {notice && (
        <p role="alert" className="text-xs text-rose">
          {notice}
        </p>
      )}
    </div>
  );
}

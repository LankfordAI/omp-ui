import { useMemo } from "react";
import { stillScene } from "@omp-ui/core/theme-backdrop";
import { svgImageSrc } from "../../lib/svg-block";
import { useTheme } from "../../lib/themes";
import { useMotionAllowed } from "../../lib/preview-media";

/**
 * Renders settled SVG source as an inert data-URI `<img>` (#780): image mode
 * runs no script and loads no external resource. With motion disallowed, CSS
 * scene animations are frozen before serialization.
 */
export function SvgPreview({ text }: { text: string }) {
  const theme = useTheme();
  const ink = theme.tokens["--color-ink"];
  const allowed = useMotionAllowed();
  const src = useMemo(
    () => svgImageSrc(allowed ? text : stillScene(text), ink),
    [allowed, ink, text],
  );
  if (src === null) {
    return (
      <div
        role="alert"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-4 text-center text-xs"
      >
        <p className="font-medium text-ink-mid">SVG could not be rendered.</p>
        <p className="text-ink-faint">Open Source to inspect the markup.</p>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt="SVG preview"
      draggable={false}
      className="md-svg img-preview-svg"
    />
  );
}

import { useEffect } from "react";
import type { Accent, AgentProfile, Mark } from "@omp-ui/core/agents/types";
import { ACCENTS, MARKS } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";

const ACCENT_STYLES: Record<Accent, { fg: string; wash: string; ring: string; label: string }> = {
  signal: { fg: "text-signal", wash: "bg-signal-wash", ring: "ring-signal/35", label: "Emerald" },
  copper: { fg: "text-copper", wash: "bg-copper-wash", ring: "ring-copper/35", label: "Amber" },
  iris: { fg: "text-iris", wash: "bg-iris-wash", ring: "ring-iris/35", label: "Violet" },
  rose: { fg: "text-rose", wash: "bg-rose-wash", ring: "ring-rose/35", label: "Rose" },
  cool: { fg: "text-think-cool", wash: "bg-think-cool/15", ring: "ring-think-cool/35", label: "Slate" },
  ink: { fg: "text-ink-mid", wash: "bg-raised", ring: "ring-line-strong", label: "Neutral" },
};

const SIZE_CLASSES: Record<16 | 20 | 28 | 36 | 64 | 88, { box: string; svg: string }> = {
  16: { box: "size-4 rounded-[4px]", svg: "size-3" },
  20: { box: "size-5 rounded-[5px]", svg: "size-3.5" },
  28: { box: "size-7 rounded-md", svg: "size-5" },
  36: { box: "size-9 rounded-lg", svg: "size-6" },
  64: { box: "size-16 rounded-xl", svg: "size-11" },
  88: { box: "size-[88px] rounded-2xl", svg: "size-14" },
};

/** Original currentColor rounded line art on a 32-unit grid, 1.75-unit strokes. */
function MarkGlyph({ mark, className }: { mark: Mark; className?: string }) {
  const common = {
    viewBox: "0 0 32 32",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };
  switch (mark) {
    case "apex":
      // Atlas: nested triangular summit
      return (
        <svg {...common}>
          <path d="M16 4.5L28 26H4L16 4.5Z" />
          <path d="M16 13L22 23.5H10L16 13Z" />
        </svg>
      );
    case "compass":
      // Scout: compass
      return (
        <svg {...common}>
          <circle cx="16" cy="16" r="11" />
          <path d="M16 7.5L19 16L16 24.5L13 16L16 7.5Z" />
          <circle cx="16" cy="16" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "shield":
      // Sentinel: pulse shield
      return (
        <svg {...common}>
          <path d="M16 4.5L26 8.5V15.5C26 21.6 21.6 26.2 16 28C10.4 26.2 6 21.6 6 15.5V8.5L16 4.5Z" />
          <path d="M9.5 16H13L15 12.5L17.5 19.5L19.5 16H22.5" />
        </svg>
      );
    case "orbit":
      return (
        <svg {...common}>
          <circle cx="16" cy="16" r="3.5" />
          <ellipse cx="16" cy="16" rx="11.5" ry="5.5" transform="rotate(-28 16 16)" />
          <circle cx="24.5" cy="11.5" r="1.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case "prism":
      return (
        <svg {...common}>
          <path d="M16 4.5L27 25H5L16 4.5Z" />
          <path d="M16 4.5V25M10.5 15L27 25" />
        </svg>
      );
    case "stack":
      return (
        <svg {...common}>
          <path d="M16 5.5L27 11L16 16.5L5 11L16 5.5Z" />
          <path d="M5 16.5L16 22L27 16.5" />
          <path d="M5 21.5L16 27L27 21.5" />
        </svg>
      );
    case "wave":
      return (
        <svg {...common}>
          <path d="M4.5 13C7.5 9 11 9 14 13C17 17 20.5 17 27.5 13" />
          <path d="M4.5 20C7.5 16 11 16 14 20C17 24 20.5 24 27.5 20" />
        </svg>
      );
    case "knot":
      return (
        <svg {...common}>
          <rect x="8.5" y="8.5" width="10" height="10" rx="3" />
          <rect x="13.5" y="13.5" width="10" height="10" rx="3" />
        </svg>
      );
    case "leaf":
      return (
        <svg {...common}>
          <path d="M7 25C7 13 14 6.5 25.5 6.5C25.5 18 19 25 7 25Z" />
          <path d="M7 25L18.5 13.5" />
        </svg>
      );
    case "beacon":
      return (
        <svg {...common}>
          <circle cx="16" cy="13" r="3" />
          <path d="M10.5 18.5C8 16 8 10 10.5 7.5M21.5 18.5C24 16 24 10 21.5 7.5" />
          <path d="M16 16V26.5M12 26.5H20" />
        </svg>
      );
    case "arch":
      return (
        <svg {...common}>
          <path d="M7 26V14.5C7 9.5 11 5.5 16 5.5C21 5.5 25 9.5 25 14.5V26" />
          <path d="M11.5 26V15.5C11.5 13 13.5 11 16 11C18.5 11 20.5 13 20.5 15.5V26" />
        </svg>
      );
    case "grid":
      return (
        <svg {...common}>
          <rect x="6" y="6" width="8" height="8" rx="1.8" />
          <rect x="18" y="6" width="8" height="8" rx="1.8" />
          <rect x="6" y="18" width="8" height="8" rx="1.8" />
          <rect x="18" y="18" width="8" height="8" rx="1.8" />
        </svg>
      );
  }
}

export interface AgentMarkProps {
  profile: Pick<AgentProfile, "mark" | "accent" | "imageDigest">;
  size: 16 | 20 | 28 | 36 | 64 | 88;
  busy: boolean;
  decorative: boolean;
  hostId?: string;
  label?: string;
  status?: "working" | "waiting" | "paused" | "offline" | "idle";
  className?: string;
}

export function AgentMark({
  profile,
  size,
  busy,
  decorative,
  hostId,
  label,
  status,
  className,
}: AgentMarkProps) {
  const accent = ACCENT_STYLES[profile.accent] ?? ACCENT_STYLES.signal;
  const dims = SIZE_CLASSES[size];
  const imageUrl = useStore((s) => (profile.imageDigest ? s.agentImageUrls[profile.imageDigest] : undefined));
  const loadImage = useStore((s) => s.loadAgentImage);

  useEffect(() => {
    if (profile.imageDigest && hostId && !imageUrl) {
      void loadImage(hostId, profile.imageDigest);
    }
  }, [hostId, imageUrl, loadImage, profile.imageDigest]);

  const dotColor =
    status === "working"
      ? "bg-signal"
      : status === "waiting"
        ? "bg-copper"
        : status === "paused"
          ? "bg-ink-faint"
          : status === "offline"
            ? "bg-rose"
            : null;

  return (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : (label ?? `${profile.mark} mark`)}
      className={cn(
        "relative inline-grid shrink-0 place-items-center overflow-visible ring-1 ring-inset",
        dims.box,
        accent.wash,
        accent.fg,
        accent.ring,
        busy && "motion-safe:animate-[pulse_2.4s_ease-in-out_infinite]",
        className,
      )}
    >
      {imageUrl ? (
        <img
          src={imageUrl}
          alt=""
          aria-hidden
          className="size-full rounded-[inherit] object-cover"
        />
      ) : (
        <MarkGlyph mark={profile.mark} className={dims.svg} />
      )}
      {dotColor && size >= 20 && (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-surface",
            dotColor,
          )}
        />
      )}
    </span>
  );
}

/** Keyboard-accessible shape and color picker for agent identity customization. */
export function AgentMarkPicker({
  mark,
  accent,
  onChange,
}: {
  mark: Mark;
  accent: Accent;
  onChange: (next: { mark: Mark; accent: Accent }) => void;
}) {
  return (
    <div className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium text-ink-mid">Shape</legend>
        <div className="grid grid-cols-6 gap-1.5" role="radiogroup" aria-label="Agent shape">
          {MARKS.map((m) => {
            const selected = m === mark;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={m}
                onClick={() => onChange({ mark: m, accent })}
                className={cn(
                  "flex min-h-9 items-center justify-center rounded-md border transition-colors pointer-coarse:min-h-11",
                  selected
                    ? "border-signal bg-raised ring-1 ring-signal"
                    : "border-line bg-sunken hover:bg-hover",
                )}
              >
                <AgentMark profile={{ mark: m, accent, imageDigest: null }} size={28} busy={false} decorative />
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium text-ink-mid">Accent</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Agent accent color">
          {ACCENTS.map((a) => {
            const selected = a === accent;
            const style = ACCENT_STYLES[a];
            return (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={a}
                onClick={() => onChange({ mark, accent: a })}
                className={cn(
                  "flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs pointer-coarse:min-h-11",
                  selected
                    ? "border-signal bg-raised font-medium text-ink"
                    : "border-line bg-sunken text-ink-mid hover:bg-hover",
                )}
              >
                <span aria-hidden className={cn("size-3 rounded-full", style.wash, "ring-1", style.ring)} />
                {style.label}
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

/**
 * Re-encodes a local PNG/JPEG/WebP still (<=2 MiB, <=4096px each axis) into a
 * metadata-free 128x128 square PNG (<=96 KiB) as raw base64 before upload.
 */
export async function encodeAgentImageFile(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Choose a PNG, JPEG, or WebP image (SVG is not allowed).");
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error("Image must be 2 MiB or smaller.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width > 4096 || bitmap.height > 4096 || bitmap.width < 1 || bitmap.height < 1) {
      throw new Error("Image dimensions must be 4096px or smaller on each axis.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const side = Math.min(bitmap.width, bitmap.height);
    const sx = Math.floor((bitmap.width - side) / 2);
    const sy = Math.floor((bitmap.height - side) / 2);
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, 128, 128);
    const { promise: blobPromise, resolve: resolveBlob } = Promise.withResolvers<Blob | null>();
    canvas.toBlob(resolveBlob, "image/png");
    const blob = await blobPromise;
    if (!blob) throw new Error("Failed to encode PNG");
    if (blob.size > 96 * 1024) throw new Error("Encoded PNG exceeds 96 KiB limit");
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]!);
    return btoa(binary);
  } finally {
    bitmap.close();
  }
}

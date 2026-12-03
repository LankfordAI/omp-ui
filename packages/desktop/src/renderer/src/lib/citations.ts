import type { CitationKind } from "./markdown";
import type { RenderItem, UserCitationEntry, UserItem } from "./transcript";
import type { ViewerImage } from "../components/ImageViewer";

export interface ResolvedCitation {
  kind: CitationKind;
  n: number;
  label: string;
  image?: { src: string; mimeType: string };
  path?: string;
  dims?: { w: number; h: number };
  previewText?: string;
  lineCount?: number;
  agent?: string;
  selector?: string;
}

export interface SessionCitationIndex {
  byKey: ReadonlyMap<string, ResolvedCitation>;
  viewerImages: readonly ViewerImage[];
  viewerIndexByKey: ReadonlyMap<string, number>;
}

const EMPTY_MAP: ReadonlyMap<string, ResolvedCitation> = new Map();
const EMPTY_INDEX_MAP: ReadonlyMap<string, number> = new Map();
const EMPTY_VIEWER_IMAGES: readonly ViewerImage[] = [];

export const EMPTY_SESSION_CITATION_INDEX: SessionCitationIndex = {
  byKey: EMPTY_MAP,
  viewerImages: EMPTY_VIEWER_IMAGES,
  viewerIndexByKey: EMPTY_INDEX_MAP,
};

const ATT_PREVIEW_MAX_LINES = 10;
const ATT_PREVIEW_MAX_CHARS = 600;

function citationKey(kind: CitationKind, n: number): string {
  return `${kind}:${n}`;
}

function formatAttachmentPreview(raw: string): { previewText: string; lineCount: number } {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const lineCount = lines.length;

  let truncated = false;
  let keptLines = lines;
  if (lines.length > ATT_PREVIEW_MAX_LINES) {
    keptLines = lines.slice(0, ATT_PREVIEW_MAX_LINES);
    truncated = true;
  }

  let preview = keptLines.join("\n");
  if (preview.length > ATT_PREVIEW_MAX_CHARS) {
    preview = preview.slice(0, ATT_PREVIEW_MAX_CHARS);
    truncated = true;
  }

  if (truncated) {
    const shownLines = preview.split("\n").length;
    const remaining = Math.max(1, lineCount - shownLines);
    preview = `${preview}\n… ${remaining} more ${remaining === 1 ? "line" : "lines"}`;
  }

  return { previewText: preview, lineCount };
}

function defaultLabel(kind: CitationKind, n: number): string {
  switch (kind) {
    case "IMG":
      return `Image #${n}`;
    case "VID":
      return `Video #${n}`;
    case "ATT":
      return `Attachment #${n}`;
    case "MDL":
      return `Model #${n}`;
  }
}

function imageDataFor(
  item: UserItem,
  imageIndex: number | undefined,
): { src: string; mimeType: string } | undefined {
  if (imageIndex === undefined || imageIndex < 1) return undefined;
  const im = item.images?.[imageIndex - 1];
  if (!im) return undefined;
  return { src: `data:${im.mimeType};base64,${im.data}`, mimeType: im.mimeType };
}

/**
 * Builds the session-wide attachment/model citation index from transcript
 * `UserItem`s in transcript order (issue #1554). Returns
 * `EMPTY_SESSION_CITATION_INDEX` on the fast path when no user item carries
 * images, documents, or explicit citation metadata.
 */
export function buildSessionCitationIndex(items: readonly RenderItem[]): SessionCitationIndex {
  let hasAny = false;
  for (const item of items) {
    if (
      item.kind === "user" &&
      ((item.images !== undefined && item.images.length > 0) ||
        (item.documents !== undefined && item.documents.length > 0) ||
        (item.citations !== undefined && item.citations.length > 0))
    ) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return EMPTY_SESSION_CITATION_INDEX;

  const byKey = new Map<string, ResolvedCitation>();
  let nextImg = 0;
  let nextVid = 0;
  let nextAtt = 0;

  for (const item of items) {
    if (item.kind !== "user") continue;

    const boundImageIndices = new Set<number>();
    const scratchPathByImageIndex = new Map<number, string>();

    const entries: readonly UserCitationEntry[] = item.citations ?? [];
    for (const entry of entries) {
      // Scratch-path-only IMG entries (no explicit ref) decorate unbound images
      // rather than minting a separate citation number ahead of order.
      if (entry.kind === "IMG" && entry.ref === undefined && entry.imageIndex !== undefined && entry.path !== undefined) {
        scratchPathByImageIndex.set(entry.imageIndex, entry.path);
        continue;
      }

      let ref = entry.ref;
      if (entry.kind === "IMG") {
        if (ref === undefined) {
          nextImg += 1;
          ref = nextImg;
        } else {
          nextImg = Math.max(nextImg, ref);
        }
      } else if (entry.kind === "VID") {
        if (ref === undefined) {
          nextVid += 1;
          ref = nextVid;
        } else {
          nextVid = Math.max(nextVid, ref);
        }
      } else if (entry.kind === "ATT") {
        if (ref === undefined) {
          nextAtt += 1;
          ref = nextAtt;
        } else {
          nextAtt = Math.max(nextAtt, ref);
        }
      } else if (entry.kind === "MDL") {
        if (ref === undefined) continue;
      }

      if (ref === undefined) continue;
      const image =
        entry.kind === "IMG" || entry.kind === "VID"
          ? imageDataFor(item, entry.imageIndex)
          : undefined;
      if (entry.kind === "IMG" && entry.imageIndex !== undefined && image !== undefined) {
        boundImageIndices.add(entry.imageIndex);
      }

      const preview =
        entry.kind === "ATT" && entry.content !== undefined
          ? formatAttachmentPreview(entry.content)
          : undefined;

      const key = citationKey(entry.kind, ref);
      const resolved: ResolvedCitation = {
        kind: entry.kind,
        n: ref,
        label: entry.label ?? defaultLabel(entry.kind, ref),
        ...(image !== undefined ? { image } : {}),
        ...(entry.path !== undefined ? { path: entry.path } : {}),
        ...(entry.dims !== undefined ? { dims: entry.dims } : {}),
        ...(preview !== undefined ? { previewText: preview.previewText, lineCount: preview.lineCount } : {}),
        ...(entry.agent !== undefined ? { agent: entry.agent } : {}),
        ...(entry.selector !== undefined ? { selector: entry.selector } : {}),
      };
      byKey.set(key, resolved);
    }

    // Bind remaining unbound images in frame order.
    const images = item.images ?? [];
    for (let idx = 0; idx < images.length; idx++) {
      const imageIndex = idx + 1;
      if (boundImageIndices.has(imageIndex)) continue;
      nextImg += 1;
      const im = images[idx]!;
      const path = scratchPathByImageIndex.get(imageIndex);
      const key = citationKey("IMG", nextImg);
      byKey.set(key, {
        kind: "IMG",
        n: nextImg,
        label: `Image #${nextImg}`,
        image: { src: `data:${im.mimeType};base64,${im.data}`, mimeType: im.mimeType },
        ...(path !== undefined ? { path } : {}),
      });
    }

    // Bind remaining documents as ATT fallback entries.
    const documents = item.documents ?? [];
    for (const doc of documents) {
      nextAtt += 1;
      const key = citationKey("ATT", nextAtt);
      if (!byKey.has(key)) {
        byKey.set(key, {
          kind: "ATT",
          n: nextAtt,
          label: doc.name,
          path: doc.path,
        });
      }
    }
  }

  // Build viewerImages in numeric order of resolved image citations.
  const imageEntries: ResolvedCitation[] = [];
  for (const resolved of byKey.values()) {
    if (resolved.kind === "IMG" && resolved.image !== undefined) {
      imageEntries.push(resolved);
    }
  }
  imageEntries.sort((a, b) => a.n - b.n);

  const viewerImages: ViewerImage[] = [];
  const viewerIndexByKey = new Map<string, number>();
  for (const entry of imageEntries) {
    const key = citationKey(entry.kind, entry.n);
    viewerIndexByKey.set(key, viewerImages.length);
    viewerImages.push({
      src: entry.image!.src,
      mimeType: entry.image!.mimeType,
      label: entry.label,
    });
  }

  return { byKey, viewerImages, viewerIndexByKey };
}

export function resolveCitation(
  index: SessionCitationIndex | null,
  kind: CitationKind,
  n: number,
): ResolvedCitation | null {
  if (index === null) return null;
  return index.byKey.get(citationKey(kind, n)) ?? null;
}

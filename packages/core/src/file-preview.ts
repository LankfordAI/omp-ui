/** Shared preview kind detection and bounded media-header confirmation. No Node imports. */

export type PreviewKind = "image" | "svg" | "markdown" | "html" | "video" | "audio";
export type MediaPreviewKind = "image" | "video" | "audio";
export type SourcePreviewKind = "svg" | "markdown" | "html";

export const PREVIEW_CAPS: Readonly<Record<PreviewKind, number>> = Object.freeze({
  image: 24 * 1024 * 1024,
  svg: 2 * 1024 * 1024,
  markdown: 2 * 1024 * 1024,
  html: 2 * 1024 * 1024,
  video: 32 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
});

const EXTENSIONS: Readonly<Record<string, PreviewKind>> = Object.freeze({
  png: "image",
  apng: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  svg: "svg",
  md: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  mp4: "video",
  m4v: "video",
  webm: "video",
  mov: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  oga: "audio",
  opus: "audio",
  m4a: "audio",
  aac: "audio",
  flac: "audio",
});

function extensionOf(filePath: string): string | null {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const base = filePath.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

export function previewKindForPath(filePath: string): PreviewKind | null {
  const ext = extensionOf(filePath);
  if (ext === null) return null;
  return EXTENSIONS[ext] ?? null;
}

export function isMediaPreviewKind(kind: PreviewKind | null): kind is MediaPreviewKind {
  return kind === "image" || kind === "video" || kind === "audio";
}

export function isSourcePreviewKind(kind: PreviewKind | null): kind is SourcePreviewKind {
  return kind === "svg" || kind === "markdown" || kind === "html";
}

export function previewKindLabel(kind: MediaPreviewKind | SourcePreviewKind): string {
  switch (kind) {
    case "image":
      return "Image";
    case "svg":
      return "SVG";
    case "html":
      return "HTML";
    case "markdown":
      return "Markdown";
    case "video":
      return "Video";
    case "audio":
      return "Audio";
  }
}

export interface ConfirmedMediaHeader {
  previewKind: MediaPreviewKind;
  mime: string;
  /** APNG/GIF with multiple frames/WebP animation. Static images are false. */
  animated: boolean;
}

function matches(bytes: Uint8Array, offset: number, tag: string): boolean {
  if (offset < 0 || offset + tag.length > bytes.length) return false;
  for (let i = 0; i < tag.length; i++) {
    if (bytes[offset + i] !== tag.charCodeAt(i)) return false;
  }
  return true;
}

function containsWithin(bytes: Uint8Array, tag: string, start: number, end: number): boolean {
  if (tag.length === 0) return true;
  const limit = Math.min(end, bytes.length) - tag.length;
  for (let i = Math.max(0, start); i <= limit; i++) {
    if (matches(bytes, i, tag)) return true;
  }
  return false;
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! * 0x1000000) +
    (bytes[offset + 1]! << 16) +
    (bytes[offset + 2]! << 8) +
    bytes[offset + 3]!
  );
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! +
    (bytes[offset + 1]! << 8) +
    (bytes[offset + 2]! << 16) +
    (bytes[offset + 3]! * 0x1000000)
  );
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]!);
  return out;
}

function isoFtypBrands(bytes: Uint8Array): string[] | null {
  if (bytes.length < 16 || !matches(bytes, 4, "ftyp")) return null;
  const boxSize = u32be(bytes, 0);
  const effectiveSize = boxSize === 0 ? bytes.length : boxSize;
  if (effectiveSize < 16 || effectiveSize > bytes.length) return null;
  if ((effectiveSize - 16) % 4 !== 0) return null;
  const brands = [asciiAt(bytes, 8, 4)];
  for (let pos = 16; pos < effectiveSize; pos += 4) brands.push(asciiAt(bytes, pos, 4));
  return brands;
}

function brandsInclude(brands: readonly string[] | null, allowed: readonly string[]): boolean {
  if (brands === null) return false;
  for (const granted of brands) {
    if (allowed.includes(granted)) return true;
  }
  return false;
}

function confirmPng(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  if (!matches(bytes, 0, "\x89PNG\r\n\x1a\n")) return null;
  let pos = 8;
  let animated = false;
  let sawIdat = false;
  while (pos + 8 <= bytes.length) {
    const length = u32be(bytes, pos);
    if (!Number.isSafeInteger(length)) return null;
    const next = pos + 12 + length;
    if (!Number.isSafeInteger(next) || next > bytes.length) return null;
    if (!sawIdat && matches(bytes, pos + 4, "acTL")) animated = true;
    if (matches(bytes, pos + 4, "IDAT")) {
      sawIdat = true;
      break;
    }
    pos = next;
  }
  if (!sawIdat) return null;
  return { mime: animated ? "image/apng" : "image/png", animated };
}

function confirmGif(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  if (!matches(bytes, 0, "GIF87a") && !matches(bytes, 0, "GIF89a")) return null;
  let frames = 0;
  let loop = false;
  if (bytes.length < 13) return { mime: "image/gif", animated: false };
  const packed = bytes[10]!;
  let pos = 13;
  if ((packed & 0x80) !== 0) {
    pos += 3 * (1 << ((packed & 0x07) + 1));
    if (pos > bytes.length) return { mime: "image/gif", animated: false };
  }
  const skipBlocks = (offset: number): number | null => {
    let p = offset;
    while (p < bytes.length) {
      const size = bytes[p++]!;
      if (size === 0) return p;
      if (p + size > bytes.length) return null;
      p += size;
    }
    return null;
  };
  while (pos < bytes.length) {
    const marker = bytes[pos++]!;
    if (marker === 0x3b) break;
    if (marker === 0x2c) {
      frames++;
      if (pos + 9 > bytes.length) break;
      const imagePacked = bytes[pos + 8]!;
      pos += 9;
      if ((imagePacked & 0x80) !== 0) {
        pos += 3 * (1 << ((imagePacked & 0x07) + 1));
        if (pos > bytes.length) break;
      }
      if (pos >= bytes.length) break;
      pos++; // LZW minimum code size
      const end = skipBlocks(pos);
      if (end === null) break;
      pos = end;
      continue;
    }
    if (marker === 0x21) {
      if (pos >= bytes.length) break;
      pos++; // extension label
      let ended = false;
      while (pos < bytes.length) {
        const size = bytes[pos++]!;
        if (size === 0) {
          ended = true;
          break;
        }
        if (pos + size > bytes.length) {
          pos = bytes.length;
          ended = false;
          break;
        }
        if (size >= 11 && matches(bytes, pos, "NETSCAPE2.0")) loop = true;
        pos += size;
      }
      if (!ended) break;
      continue;
    }
    break;
  }
  return { mime: "image/gif", animated: frames > 1 || loop };
}

function confirmWebp(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  if (bytes.length < 12 || !matches(bytes, 0, "RIFF") || !matches(bytes, 8, "WEBP")) return null;
  let pos = 12;
  let animated = false;
  while (pos + 8 <= bytes.length) {
    const size = u32le(bytes, pos + 4);
    const payload = pos + 8;
    const next = payload + size;
    if (!Number.isSafeInteger(next) || next > bytes.length) return null;
    if (matches(bytes, pos, "VP8X") && size >= 1 && (bytes[payload]! & 0x02) !== 0) animated = true;
    if (matches(bytes, pos, "ANIM")) animated = true;
    pos = next + (size & 1);
    if (pos > bytes.length) return null;
  }
  return { mime: "image/webp", animated };
}

function confirmAvif(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  const brands = isoFtypBrands(bytes);
  if (!brandsInclude(brands, ["avif", "avis"])) return null;
  return { mime: "image/avif", animated: false };
}

function confirmJpeg(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    ? { mime: "image/jpeg", animated: false }
    : null;
}

function confirmBmp(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return matches(bytes, 0, "BM") ? { mime: "image/bmp", animated: false } : null;
}

function confirmIco(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0
    ? { mime: "image/x-icon", animated: false }
    : null;
}

const MP4_BRANDS = ["isom", "iso2", "mp41", "mp42", "avc1", "mp71"] as const;
const M4A_BRANDS = ["M4A ", "M4B ", "M4P ", "mp41", "mp42", "isom", "iso2"] as const;

function confirmMp4(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return brandsInclude(isoFtypBrands(bytes), MP4_BRANDS)
    ? { mime: "video/mp4", animated: false }
    : null;
}

function confirmMov(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return brandsInclude(isoFtypBrands(bytes), ["qt  "])
    ? { mime: "video/quicktime", animated: false }
    : null;
}

function confirmWebm(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  if (!matches(bytes, 0, "\x1a\x45\xdf\xa3")) return null;
  return containsWithin(bytes, "webm", 4, 64)
    ? { mime: "video/webm", animated: false }
    : null;
}

function confirmMp3(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  if (matches(bytes, 0, "ID3")) return { mime: "audio/mpeg", animated: false };
  if (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2)
  ) {
    return { mime: "audio/mpeg", animated: false };
  }
  return null;
}

function confirmWav(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return bytes.length >= 12 && matches(bytes, 0, "RIFF") && matches(bytes, 8, "WAVE")
    ? { mime: "audio/wav", animated: false }
    : null;
}

function confirmOgg(bytes: Uint8Array, mime: string): { mime: string; animated: boolean } | null {
  return matches(bytes, 0, "OggS") ? { mime, animated: false } : null;
}

function confirmM4a(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return brandsInclude(isoFtypBrands(bytes), M4A_BRANDS)
    ? { mime: "audio/mp4", animated: false }
    : null;
}

function confirmAac(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf0) === 0xf0
    ? { mime: "audio/aac", animated: false }
    : null;
}

function confirmFlac(bytes: Uint8Array): { mime: string; animated: boolean } | null {
  return matches(bytes, 0, "fLaC") ? { mime: "audio/flac", animated: false } : null;
}

export function confirmMediaHeader(filePath: string, bytes: Uint8Array): ConfirmedMediaHeader | null {
  const ext = extensionOf(filePath);
  if (ext === null) return null;
  const kind = EXTENSIONS[ext];
  if (!isMediaPreviewKind(kind)) return null;
  let result: { mime: string; animated: boolean } | null;
  switch (ext) {
    case "png":
    case "apng":
      result = confirmPng(bytes);
      break;
    case "jpg":
    case "jpeg":
      result = confirmJpeg(bytes);
      break;
    case "gif":
      result = confirmGif(bytes);
      break;
    case "webp":
      result = confirmWebp(bytes);
      break;
    case "avif":
      result = confirmAvif(bytes);
      break;
    case "bmp":
      result = confirmBmp(bytes);
      break;
    case "ico":
      result = confirmIco(bytes);
      break;
    case "mp4":
    case "m4v":
      result = confirmMp4(bytes);
      break;
    case "webm":
      result = confirmWebm(bytes);
      break;
    case "mov":
      result = confirmMov(bytes);
      break;
    case "mp3":
      result = confirmMp3(bytes);
      break;
    case "wav":
      result = confirmWav(bytes);
      break;
    case "ogg":
    case "oga":
      result = confirmOgg(bytes, "audio/ogg");
      break;
    case "opus":
      result = confirmOgg(bytes, "audio/opus");
      break;
    case "m4a":
      result = confirmM4a(bytes);
      break;
    case "aac":
      result = confirmAac(bytes);
      break;
    case "flac":
      result = confirmFlac(bytes);
      break;
    default:
      result = null;
  }
  if (result === null) return null;
  return { previewKind: kind, mime: result.mime, animated: result.animated };
}

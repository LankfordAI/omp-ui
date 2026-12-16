import { describe, expect, it } from "vitest";
import {
  confirmMediaHeader,
  isMediaPreviewKind,
  isSourcePreviewKind,
  PREVIEW_CAPS,
  previewKindForPath,
  previewKindLabel,
  type PreviewKind,
} from "./file-preview";

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function writeU32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function writeU32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function pngChunk(type: string, payload: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  writeU32BE(out, 0, payload.length);
  out.set(ascii(type), 4);
  out.set(payload, 8);
  return out;
}

const PNG_SIG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_STATIC = concat(PNG_SIG, pngChunk("IHDR", new Uint8Array(13)), pngChunk("IDAT"));
const PNG_ANIMATED = concat(PNG_SIG, pngChunk("acTL", new Uint8Array(8)), pngChunk("IDAT"));

const GIF_LSD = new Uint8Array(7);
function gifFrame(): Uint8Array {
  return Uint8Array.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0]);
}
const GIF_STATIC = concat(ascii("GIF89a"), GIF_LSD, Uint8Array.of(0x3b));
const GIF_MULTI = concat(ascii("GIF89a"), GIF_LSD, gifFrame(), gifFrame(), Uint8Array.of(0x3b));
const GIF_LOOP = concat(
  ascii("GIF89a"),
  GIF_LSD,
  Uint8Array.of(0x21, 0xff, 0x0b),
  ascii("NETSCAPE2.0"),
  Uint8Array.of(0x00, 0x3b),
);

function webpChunk(type: string, payload: Uint8Array = new Uint8Array()): Uint8Array {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  out.set(ascii(type), 0);
  writeU32LE(out, 4, payload.length);
  out.set(payload, 8);
  return out;
}

const RIFF_WEBP = concat(ascii("RIFF"), new Uint8Array(4), ascii("WEBP"));
const WEBP_STATIC = RIFF_WEBP;
const WEBP_VP8X_ANIM = concat(RIFF_WEBP, webpChunk("VP8X", Uint8Array.of(0x02)));
const WEBP_ANIM_CHUNK = concat(RIFF_WEBP, webpChunk("ANIM"));

function isoBox(major: string, compatible: readonly string[] = []): Uint8Array {
  const size = 16 + compatible.length * 4;
  const out = new Uint8Array(size);
  writeU32BE(out, 0, size);
  out.set(ascii("ftyp"), 4);
  out.set(ascii(major), 8);
  // minor version at 12..16 stays zero
  for (let i = 0; i < compatible.length; i++) out.set(ascii(compatible[i]!), 16 + i * 4);
  return out;
}

const AVIF = isoBox("avif");
const VIDEO_MP4 = isoBox("isom");
const VIDEO_MP4_COMPAT = isoBox("M4A ", ["isom"]);
const VIDEO_MOV = isoBox("qt  ");
const WEBM = concat(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]), ascii("...webm..."));

describe("preview kind detection and labels", () => {
  const extensions: ReadonlyArray<[string, PreviewKind | null]> = [
    ["a.png", "image"],
    ["a.apng", "image"],
    ["a.jpg", "image"],
    ["a.jpeg", "image"],
    ["a.gif", "image"],
    ["a.webp", "image"],
    ["a.avif", "image"],
    ["a.bmp", "image"],
    ["a.ico", "image"],
    ["a.svg", "svg"],
    ["a.md", "markdown"],
    ["a.markdown", "markdown"],
    ["a.mp4", "video"],
    ["a.webm", "video"],
    ["a.mov", "video"],
    ["a.mp3", "audio"],
    ["a.wav", "audio"],
    ["a.ogg", "audio"],
    ["a.oga", "audio"],
    ["a.opus", "audio"],
    ["a.m4a", "audio"],
    ["a.aac", "audio"],
    ["a.flac", "audio"],
  ];

  it("maps every accepted extension case-insensitively and ignores unknown paths", () => {
    for (const [name, kind] of extensions) {
      expect(previewKindForPath(name), name).toBe(kind);
      expect(previewKindForPath(name.toUpperCase()), name).toBe(kind);
      expect(previewKindForPath(`assets/${name}`), name).toBe(kind);
    }
    expect(previewKindForPath("README")).toBeNull();
    expect(previewKindForPath("notes.txt")).toBeNull();
    expect(previewKindForPath(".png")).toBeNull();
    expect(previewKindForPath("trailing.")).toBeNull();
  });

  it("classifies media/source kinds and labels them", () => {
    expect(isMediaPreviewKind("image")).toBe(true);
    expect(isMediaPreviewKind("video")).toBe(true);
    expect(isMediaPreviewKind("audio")).toBe(true);
    expect(isMediaPreviewKind("svg")).toBe(false);
    expect(isMediaPreviewKind(null)).toBe(false);
    expect(isSourcePreviewKind("svg")).toBe(true);
    expect(isSourcePreviewKind("markdown")).toBe(true);
    expect(isSourcePreviewKind("html")).toBe(true);
    expect(isSourcePreviewKind("image")).toBe(false);

    expect(previewKindForPath("demo.html")).toBe("html");
    expect(previewKindForPath("demo.HTM")).toBe("html");
    expect(previewKindLabel("image")).toBe("Image");
    expect(previewKindLabel("svg")).toBe("SVG");
    expect(previewKindLabel("markdown")).toBe("Markdown");
    expect(previewKindLabel("html")).toBe("HTML");
    expect(previewKindLabel("video")).toBe("Video");
    expect(previewKindLabel("audio")).toBe("Audio");
  });

  it("pins the per-kind preview caps", () => {
    expect(PREVIEW_CAPS).toEqual({
      image: 24 * 1024 * 1024,
      svg: 2 * 1024 * 1024,
      markdown: 2 * 1024 * 1024,
      html: 2 * 1024 * 1024,
      video: 32 * 1024 * 1024,
      audio: 16 * 1024 * 1024,
    });
  });
});

describe("confirmMediaHeader", () => {
  const cases: ReadonlyArray<[string, Uint8Array, { kind: string; mime: string; animated?: boolean }]> = [
    ["hero.png", PNG_STATIC, { kind: "image", mime: "image/png" }],
    ["hero.apng", PNG_ANIMATED, { kind: "image", mime: "image/apng", animated: true }],
    ["hero.jpg", Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), { kind: "image", mime: "image/jpeg" }],
    ["hero.jpeg", Uint8Array.of(0xff, 0xd8, 0xff), { kind: "image", mime: "image/jpeg" }],
    ["hero.gif", GIF_STATIC, { kind: "image", mime: "image/gif" }],
    ["hero.webp", WEBP_STATIC, { kind: "image", mime: "image/webp" }],
    ["hero.avif", AVIF, { kind: "image", mime: "image/avif" }],
    ["hero.bmp", ascii("BM"), { kind: "image", mime: "image/bmp" }],
    ["hero.ico", Uint8Array.of(0, 0, 1, 0), { kind: "image", mime: "image/x-icon" }],
    ["demo.mp4", VIDEO_MP4, { kind: "video", mime: "video/mp4" }],
    ["demo.mp4", VIDEO_MP4_COMPAT, { kind: "video", mime: "video/mp4" }],
    ["demo.webm", WEBM, { kind: "video", mime: "video/webm" }],
    ["demo.mov", VIDEO_MOV, { kind: "video", mime: "video/quicktime" }],
    ["chime.mp3", ascii("ID3"), { kind: "audio", mime: "audio/mpeg" }],
    ["chime.mp3", Uint8Array.of(0xff, 0xfb, 0x90), { kind: "audio", mime: "audio/mpeg" }],
    ["chime.wav", concat(ascii("RIFF"), new Uint8Array(4), ascii("WAVE")), { kind: "audio", mime: "audio/wav" }],
    ["chime.ogg", ascii("OggS"), { kind: "audio", mime: "audio/ogg" }],
    ["chime.oga", ascii("OggS"), { kind: "audio", mime: "audio/ogg" }],
    ["chime.opus", ascii("OggS"), { kind: "audio", mime: "audio/opus" }],
    ["chime.m4a", isoBox("M4A "), { kind: "audio", mime: "audio/mp4" }],
    ["chime.aac", Uint8Array.of(0xff, 0xf1), { kind: "audio", mime: "audio/aac" }],
    ["chime.flac", ascii("fLaC"), { kind: "audio", mime: "audio/flac" }],
  ];

  it("confirms each media extension and family with returned MIME", () => {
    for (const [name, bytes, expected] of cases) {
      const confirmed = confirmMediaHeader(name, bytes);
      expect(confirmed, name).not.toBeNull();
      expect(confirmed).toEqual({
        previewKind: expected.kind,
        mime: expected.mime,
        animated: expected.animated ?? false,
      });
    }
  });

  it("detects animated GIFs by multiple frames or the NETSCAPE loop extension", () => {
    expect(confirmMediaHeader("two.gif", GIF_MULTI)).toEqual({
      previewKind: "image",
      mime: "image/gif",
      animated: true,
    });
    expect(confirmMediaHeader("loop.gif", GIF_LOOP)).toEqual({
      previewKind: "image",
      mime: "image/gif",
      animated: true,
    });
  });

  it("detects animated WebP via VP8X animation bit and ANIM chunk", () => {
    expect(confirmMediaHeader("a.webp", WEBP_VP8X_ANIM)?.animated).toBe(true);
    expect(confirmMediaHeader("b.webp", WEBP_ANIM_CHUNK)?.animated).toBe(true);
  });

  it("rejects mismatched extension and magic bytes", () => {
    expect(confirmMediaHeader("fake.png", ascii("plain text"))).toBeNull();
    expect(confirmMediaHeader("fake.jpg", PNG_STATIC)).toBeNull();
    expect(confirmMediaHeader("fake.webm", VIDEO_MP4)).toBeNull();
    expect(confirmMediaHeader("fake.mp4", VIDEO_MOV)).toBeNull();
    expect(confirmMediaHeader("fake.m4a", VIDEO_MOV)).toBeNull();
    expect(confirmMediaHeader("fake.aac", isoBox("M4A "))).toBeNull();
    expect(confirmMediaHeader("fake.wav", ascii("RIFF....WAVX"))).toBeNull();
    expect(confirmMediaHeader("diagram.svg", ascii("<svg/>"))).toBeNull();
    expect(confirmMediaHeader("README.md", ascii("# hi"))).toBeNull();
    expect(confirmMediaHeader("notes.txt", ascii("hello"))).toBeNull();
  });

  it("never confirms formats from missing required header bytes", () => {
    expect(confirmMediaHeader("a.png", PNG_SIG.subarray(0, 4))).toBeNull();
    expect(confirmMediaHeader("a.bmp", ascii("B"))).toBeNull();
    expect(confirmMediaHeader("a.ico", Uint8Array.of(0, 0, 1))).toBeNull();
    expect(confirmMediaHeader("a.webp", ascii("RIFF"))).toBeNull();
    expect(confirmMediaHeader("a.mp3", Uint8Array.of(0xff))).toBeNull();
    expect(confirmMediaHeader("a.wav", ascii("RIFF....WAV"))).toBeNull();
    expect(confirmMediaHeader("a.flac", ascii("fLa"))).toBeNull();
    expect(confirmMediaHeader("a.aac", Uint8Array.of(0xff))).toBeNull();
    expect(confirmMediaHeader("a.webm", ascii("\x1a\x45\xdf\xa3..."))).toBeNull();
    expect(confirmMediaHeader("a.mp4", ascii("....ftypisom"))).toBeNull();
  });

  it("handles malformed bounds without throwing", () => {
    const malformedPng = new Uint8Array(16);
    malformedPng.set(PNG_SIG, 0);
    malformedPng.set(Uint8Array.of(0xff, 0xff, 0xff, 0xff), 8);
    malformedPng.set(ascii("IDAT"), 12);
    expect(() => confirmMediaHeader("bad.png", malformedPng)).not.toThrow();
    expect(confirmMediaHeader("bad.png", malformedPng)).toBeNull();

    const malformedWebp = concat(
      RIFF_WEBP,
      ascii("VP8X"),
      Uint8Array.of(0xff, 0xff, 0xff, 0xff),
    );
    expect(() => confirmMediaHeader("bad.webp", malformedWebp)).not.toThrow();
    expect(confirmMediaHeader("bad.webp", malformedWebp)).toBeNull();

    const malformedAvif = concat(new Uint8Array(4), ascii("ftypavif"));
    expect(() => confirmMediaHeader("bad.avif", malformedAvif)).not.toThrow();
    expect(confirmMediaHeader("bad.avif", malformedAvif)).toBeNull();

    const truncatedGif = concat(ascii("GIF89a"), GIF_LSD, Uint8Array.of(0x2c, 1, 2));
    expect(() => confirmMediaHeader("bad.gif", truncatedGif)).not.toThrow();
    expect(confirmMediaHeader("bad.gif", truncatedGif)).toEqual({
      previewKind: "image",
      mime: "image/gif",
      animated: false,
    });
  });
});

import { describe, expect, it } from "vitest";
import themeSources from "./theme-sources.json";
import type { ThemeSource } from "./theme";
import {
  BACKDROP_IMAGE_BYTES_MAX,
  BACKDROP_VIDEO_BYTES_MAX,
  backdropFloors,
  checkBackdropBytes,
  isThemeBackdrop,
  sceneFrameHtml,
  stillScene,
} from "./theme-backdrop";

const curated = themeSources as ThemeSource[];
const byId = (id: string): ThemeSource => curated.find((theme) => theme.id === id)!;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const svg = (body: string): Uint8Array =>
  utf8(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`);

function mp4Ftyp(majorBrand: string, compat: readonly string[] = [], extendedSize = false): Uint8Array {
  const size = (extendedSize ? 16 : 8) + 8 + compat.length * 4;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, extendedSize ? 1 : size, false);
  bytes.set(utf8("ftyp"), 4);
  let offset = 8;
  if (extendedSize) {
    view.setUint32(8, 0, false);
    view.setUint32(12, size, false);
    offset = 16;
  }
  bytes.set(utf8(majorBrand), offset);
  bytes.set([0, 0, 2, 0], offset + 4);
  for (let i = 0; i < compat.length; i++) bytes.set(utf8(compat[i]!), offset + 8 + i * 4);
  return bytes;
}

function ebmlHeader(children: Uint8Array[]): Uint8Array {
  const bodyLength = children.reduce((sum, child) => sum + child.length, 0);
  if (bodyLength >= 0x7f) throw new Error("test helper supports < 127 byte EBML headers");
  const out = new Uint8Array(5 + bodyLength);
  out.set([0x1a, 0x45, 0xdf, 0xa3, 0x80 | bodyLength], 0);
  let pos = 5;
  for (const child of children) {
    out.set(child, pos);
    pos += child.length;
  }
  return out;
}

function ebmlString(id: readonly number[], value: string, trailingZeroes = 0): Uint8Array {
  const raw = utf8(value);
  const len = raw.length + trailingZeroes;
  const out = new Uint8Array(id.length + 1 + len);
  out.set(id, 0);
  out[id.length] = 0x80 | len;
  out.set(raw, id.length + 1);
  return out;
}

describe("backdropFloors", () => {
  it.each([
    ["graphite", { void: 81, sunken: 82, reading: 87, overlay: 55 }],
    ["nord", { void: 78, sunken: 81, reading: 97, overlay: 50 }],
    ["light", { void: 88, sunken: 86, reading: 83, overlay: 50 }],
    ["solarized-light", { void: 89, sunken: 86, reading: 93, overlay: 50 }],
  ] as const)("%s", (id, expected) => {
    expect(backdropFloors(byId(id).tokens)).toEqual(expected);
  });

  it("returns 100 for a plane whose text fails even when opaque", () => {
    const tokens = { ...byId("graphite").tokens };
    tokens["--color-sunken"] = tokens["--color-ink-faint"];
    expect(backdropFloors(tokens).sunken).toBe(100);
  });
});

describe("checkBackdropBytes", () => {
  it("accepts a PNG as an image and a plain SVG as a scene", () => {
    expect(checkBackdropBytes(new Uint8Array([...PNG_HEAD, 0, 0, 0, 0]))).toEqual({
      ok: true,
      kind: "image",
      mime: "image/png",
    });
    expect(checkBackdropBytes(svg('<rect width="10" height="10" fill="#123456"/>'))).toEqual({
      ok: true,
      kind: "scene",
      mime: "image/svg+xml",
    });
  });

  it("accepts a 4 MiB scene and refuses one byte more", () => {
    const scene = svg(" ".repeat(4 * 1024 * 1024 - svg("").length));
    expect(checkBackdropBytes(scene)).toEqual({ ok: true, kind: "scene", mime: "image/svg+xml" });
    const oversized = new Uint8Array(scene.length + 1);
    oversized.set(scene);
    oversized[scene.length] = 0x20;
    expect(checkBackdropBytes(oversized).ok).toBe(false);
  });
  it("accepts valid MP4 (standard and 64-bit extended size) and WebM containers", () => {
    for (const sample of [
      mp4Ftyp("isom", ["isom", "av01", "iso2", "mp41"]),
      mp4Ftyp("mp42", ["mp42", "isom"]),
      mp4Ftyp("av01"),
      mp4Ftyp("isom", ["mp41"], true),
    ]) {
      expect(checkBackdropBytes(sample)).toEqual({ ok: true, kind: "video", mime: "video/mp4" });
    }
    expect(checkBackdropBytes(ebmlHeader([ebmlString([0x42, 0x82], "webm")]))).toEqual({
      ok: true,
      kind: "video",
      mime: "video/webm",
    });
    expect(checkBackdropBytes(ebmlHeader([ebmlString([0x42, 0x82], "webm", 2)]))).toEqual({
      ok: true,
      kind: "video",
      mime: "video/webm",
    });
  });

  it("accepts a 16 MiB video and refuses one byte more", () => {
    const atMax = new Uint8Array(BACKDROP_VIDEO_BYTES_MAX);
    atMax.set(mp4Ftyp("isom", ["mp41"]));
    expect(checkBackdropBytes(atMax)).toEqual({ ok: true, kind: "video", mime: "video/mp4" });
    const over = new Uint8Array(BACKDROP_VIDEO_BYTES_MAX + 1);
    over.set(mp4Ftyp("isom", ["mp41"]));
    expect(checkBackdropBytes(over)).toEqual({ ok: false, message: "video backdrops can be at most 16 MiB" });
  });

  it("accepts in-document references", () => {
    expect(checkBackdropBytes(svg('<use href="#a"/><rect fill="url(#g)"/>')).ok).toBe(true);
  });

  it.each([
    ["empty", new Uint8Array()],
    ["GIF", utf8("GIF89a\0\0")],
    ["oversized raster", (() => {
      const bytes = new Uint8Array(BACKDROP_IMAGE_BYTES_MAX + 1);
      bytes.set(PNG_HEAD);
      return bytes;
    })()],
    ["script", svg("<script>alert(1)</script>")],
    ["foreignObject", svg("<foreignObject/>")],
    ["SMIL", svg('<animate attributeName="x"/>')],
    ["meta refresh breakout", svg('<meta http-equiv="refresh" content="0; url=https://attacker/"/>')],
    ["meta inside title", svg('<title><meta http-equiv="refresh" content="0; url=https://attacker/"/></title>')],
    ["trailing meta after closing svg", utf8('<svg></svg><meta http-equiv="refresh" content="0; url=https://attacker/"/>')],
    ["HTML5 breakout br tag", svg("<br/>")],
    ["anchor tag", svg('<a href="https://attacker/"/>')],
    ["HTML5 font breakout", svg('<font color="red">x</font>')],
    ["unquoted external href", svg("<image href=https://attacker/x.png/>")],
    ["inline event handler", utf8('<svg onload="x"/>')],
    ["parser-differential <!--> comment", utf8('<svg><!--><meta http-equiv="refresh" content="0; url=https://attacker/"/></svg>')],
    ["parser-differential --!> comment", utf8('<svg><!-- ok --!><meta http-equiv="refresh" content="0; url=https://attacker/"/></svg>')],
    ["trailing markup after root svg", utf8("<svg><rect/></svg><g/>")],
    ["external href", svg('<image href="https://example.com/a.png"/>')],
    ["@import", svg("<style>@import 'x.css';</style>")],
    ["external url()", svg('<rect fill="url(https://example.com/a.svg#g)"/>')],
    ["QuickTime MOV", mp4Ftyp("qt  ")],
    ["AVIF", mp4Ftyp("avif")],
    ["HEIC", mp4Ftyp("heic")],
    ["truncated 12-byte MP4 ftyp", new Uint8Array([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])],
    ["extended-size MP4 with size < 24", new Uint8Array([0, 0, 0, 1, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0, 0, 0, 0, 20, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])],
    ["extended-size MP4 exceeding length", new Uint8Array([0, 0, 0, 1, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0, 0, 0, 0, 40, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])],
    [
      "Matroska with stray webm string",
      ebmlHeader([ebmlString([0x42, 0x86], "webm"), ebmlString([0x42, 0x82], "matroska")]),
    ],
  ])("refuses %s", (_name, bytes) => {
    expect(checkBackdropBytes(bytes).ok).toBe(false);
  });
});

describe("stillScene", () => {
  const extractStillLayer = (output: string): string => {
    const match = /^<svg[^>]*><style>([\s\S]*?)<\/style>/.exec(output);
    expect(match).not.toBeNull();
    return match![1]!;
  };

  it("inserts the freeze-only still layer for pure-vector scenes without <image>", () => {
    const raw =
      '<svg viewBox="0 0 1 1"><style>.orb{animation:drift 4s linear infinite}</style><rect class="orb"/></svg>';
    const still = stillScene(raw);
    expect(still.startsWith('<svg viewBox="0 0 1 1"><style>@layer omp-still')).toBe(true);
    expect(still.endsWith('<style>.orb{animation:drift 4s linear infinite}</style><rect class="orb"/></svg>')).toBe(
      true,
    );
    expect(extractStillLayer(still)).toBe(
      "@layer omp-still{*,*::before,*::after{animation:none!important;transition:none!important}}",
    );
  });

  it("keeps freeze-only behavior when <image> only appears inside an XML comment", () => {
    const raw =
      '<svg viewBox="0 0 1 1"><!-- <image href="data:image/png;base64,AA=="/> --><style>.orb{animation:drift 4s infinite}</style><circle class="orb"/></svg>';
    expect(extractStillLayer(stillScene(raw))).not.toContain("display:none!important");
  });

  it("hides CSS-animated selectors and protects svg/image/ancestors on raster-wallpaper scenes", () => {
    const raw = [
      '<svg viewBox="0 0 10 10">',
      "<style>",
      "@keyframes fall{to{transform:translateY(10px)}}",
      ".bg{opacity:1}",
      ".snow,.leaf{animation:fall 6s linear infinite}",
      ".f>rect{animation:2s steps(4, end) shimmer infinite}",
      ".spark{animation-name:none,twinkle;animation-duration:3s}",
      ".only-dur{animation-duration:4s;animation-delay:1s}",
      "</style>",
      '<image href="data:image/png;base64,AA=="/>',
      '<g class="f"><rect/></g>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(":is(.snow,.leaf,.f>rect,.spark,[style*=\"animation:\" i],[style*=\"animation-name\" i])");
    expect(css).toContain(
      ':not(svg,image,:has(image),[style*="animation:none" i],[style*="animation: none" i],[style*="animation-name:none" i],[style*="animation-name: none" i]){display:none!important}',
    );
    expect(css).not.toContain(".bg");
    expect(css).not.toContain(".only-dur");
    expect(css).not.toContain("to{");
  });

  it("recurses into conditional/grouping at-rules and skips @keyframes and prefers-reduced-motion", () => {
    const raw = [
      "<svg>",
      "<style>",
      '@charset "utf-8";',
      "@layer base, fx;",
      "@-webkit-keyframes k{from{opacity:0}to{opacity:1}}",
      "@media screen{.m{animation:k 2s infinite}}",
      "@media (prefers-reduced-motion: reduce){.rm{animation:k 2s infinite}}",
      "@supports (display:block){@layer fx{.sup{animation-name:k}}}",
      "@container (min-width: 1px){.ctr{animation:k 1s}}",
      "@scope (.root){.sc{animation:k 1s}}",
      "</style>",
      '<image href="data:image/png;base64,AA=="/>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(":is(.m,.sup,.ctr,.sc,[style*=\"animation:\" i],[style*=\"animation-name\" i])");
    expect(css).not.toContain(".rm");
  });

  it("honors animation: none / animation-name: none overrides and nameless shorthands", () => {
    const raw = [
      "<svg>",
      "<style>",
      ".off1{animation:spin 2s infinite;animation:none}",
      ".off2{animation:spin 2s infinite;animation-name:none}",
      ".off3{animation:2s cubic-bezier(0.4, 0, 0.2, 1) infinite}",
      ".off4{animation:none, unset}",
      ".off5{animation-name:inherit}",
      ".on1{animation:none;animation:spin 2s}",
      ".on2{animation:spin 2s !important;animation:none}",
      "</style>",
      '<image href="data:image/png;base64,AA=="/>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(':is(.on1,.on2,[style*="animation:" i],[style*="animation-name" i])');
    for (const omitted of [".off1", ".off2", ".off3", ".off4", ".off5"]) {
      expect(css).not.toContain(omitted);
    }
  });

  it("resolves native CSS nesting including &, relative combinators, nested @media, and quoted &", () => {
    const raw = [
      "<svg>",
      "<style>",
      ".scene{fill:none;.snow{animation:fall 6s infinite}>.leaf{animation:fall 4s}[data-k=\"x&amp;y\"]{animation:fall 2s}}",
      ".flake{&.active{animation:fall 3s}}",
      ".a,.b{.petal{animation:fall 5s}}",
      ".m-in{@media screen{animation:fall 2s}}",
      ".rm-in{@media (prefers-reduced-motion: reduce){animation:fall 2s}}",
      ".skip::before{.inner{animation:fall 1s}}",
      "</style>",
      '<image href="data:image/png;base64,AA=="/>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(
      ':is(.scene .snow,.scene >.leaf,.scene [data-k="x&amp;y"],.flake.active,:is(.a,.b) .petal,.m-in,[style*="animation:" i],[style*="animation-name" i])',
    );
    expect(css).not.toContain(".rm-in");
    expect(css).not.toContain(".inner");
    // Parent `.scene` itself is not animated and must not appear bare in the selector list.
    expect(css).not.toContain(",.scene,");
    expect(css).not.toContain(":is(.scene,");
  });

  it("handles CDATA, XML entities, CSS comments, pseudo-elements, inline styles, and XML-safe escaping", () => {
    const raw = [
      "<svg>",
      '<!-- <style>.commented-out{animation:spin 1s}</style> -->',
      "<style><![CDATA[/* block */ .p > rect /* c */ { animation: /* c */ drift 5s; } .p::before { animation: drift 5s; }]]></style>",
      '<style>.e&gt;circle{animation:ease/*c*/none}.g[data-a="x&amp;y"]&gt;path{animation:drift 2s}.esc[data-b="]]&gt;"]{animation:drift 2s}</style>',
      '<image href="data:image/png;base64,AA=="/>',
      '<rect style="animation: spin 2s infinite"/>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain('.p > rect,.g[data-a="x&amp;y"]>path,.esc[data-b="]]&gt;"]');
    expect(css).toContain('[style*="animation:" i],[style*="animation-name" i]');
    expect(css).not.toContain(".commented-out");
    expect(css).not.toContain(".p::before");
    expect(css).not.toContain(".e>circle");
  });

  it("emits inline-animation selectors even when a raster-wallpaper scene has no <style> block", () => {
    const raw = '<svg><image href="data:image/png;base64,AA=="/><rect style="animation: spin 2s infinite"/></svg>';
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(':is([style*="animation:" i],[style*="animation-name" i])');
    expect(css).toContain("{display:none!important}");
  });

  it("skips selectors with unsafe XML/CSS delimiters and deduplicates across multiple <style> blocks", () => {
    const raw = [
      "<svg>",
      "<style>.dup{animation:a 1s}.bad&lt;x{animation:a 1s}</style>",
      "<style>.dup{animation:b 2s}:is(.a, .b){animation:a 1s}</style>",
      '<image href="data:image/png;base64,AA=="/>',
      "</svg>",
    ].join("");
    const css = extractStillLayer(stillScene(raw));
    expect(css).toContain(":is(.dup,:is(.a, .b),[style*=\"animation:\" i],[style*=\"animation-name\" i])");
    expect(css).not.toContain(".bad");
  });

  it("returns non-SVG text unchanged", () => {
    expect(stillScene("not a scene")).toBe("not a scene");
  });
});

describe("sceneFrameHtml", () => {
  it("wraps SVG with tightened CSP, strips XML/DOCTYPE/comments, and injects preserveAspectRatio when absent", () => {
    const raw = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<!-- header --><svg viewBox="0 0 10 10"><title>Calm</title><desc>Scene</desc><style>@keyframes p{to{opacity:.5}}</style><use href="#a"/><image href="data:image/png;base64,AA=="/><rect id="a"/></svg>`;
    expect(checkBackdropBytes(utf8(raw))).toEqual({ ok: true, kind: "scene", mime: "image/svg+xml" });
    const html = sceneFrameHtml(raw);
    expect(html).not.toBeNull();
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain(
      "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:;",
    );
    expect(html).not.toContain("<?xml");
    expect(html).not.toContain("<!DOCTYPE svg");
    expect(html).not.toContain("<!-- header -->");
    expect(html).toContain('<svg viewBox="0 0 10 10" preserveAspectRatio="xMidYMid slice"><title>Calm</title>');
  });

  it("preserves an existing preserveAspectRatio attribute", () => {
    const html = sceneFrameHtml('<svg viewBox="0 0 10 10" preserveAspectRatio="none"><rect/></svg>');
    expect(html).toContain('<svg viewBox="0 0 10 10" preserveAspectRatio="none"><rect/></svg>');
    expect(html).not.toContain("xMidYMid slice");
  });

  it.each([
    ["meta refresh", '<svg><meta http-equiv="refresh" content="0; url=https://attacker/"/></svg>'],
    ["meta inside title", '<svg><title><meta http-equiv="refresh" content="0; url=https://attacker/"/></title></svg>'],
    ["trailing meta", '<svg></svg><meta http-equiv="refresh" content="0; url=https://attacker/"/>'],
    ["br breakout", "<svg><br/></svg>"],
    ["anchor", '<svg><a href="https://attacker/"/></svg>'],
    ["unquoted external href", "<svg><image href=https://attacker/x.png/></svg>"],
    ["inline handler", '<svg onload="x"/>'],
    ["parser-differential comment", '<svg><!--><meta http-equiv="refresh" content="0; url=https://attacker/"/></svg>'],
    ["abrupt comment close", '<svg><!-- x --!><rect/></svg>'],
    ["trailing element", "<svg><rect/></svg><g/>"],
  ])("returns null for unsafe SVG (%s)", (_label, raw) => {
    expect(sceneFrameHtml(raw)).toBeNull();
  });
});

describe("isThemeBackdrop", () => {
  const valid = { assetHash: "a".repeat(64), kind: "scene", mime: "image/svg+xml", blur: 12 };

  it("accepts well-formed references for image, scene, and video", () => {
    expect(isThemeBackdrop(valid)).toBe(true);
    expect(isThemeBackdrop({ ...valid, kind: "image", mime: "image/png" })).toBe(true);
    expect(isThemeBackdrop({ ...valid, kind: "video", mime: "video/mp4" })).toBe(true);
    expect(isThemeBackdrop({ ...valid, kind: "video", mime: "video/webm" })).toBe(true);
  });

  it("refuses mismatched kind/mime pairs, an out-of-range blur, or an extra key", () => {
    expect(isThemeBackdrop({ ...valid, mime: "image/png" })).toBe(false);
    expect(isThemeBackdrop({ ...valid, kind: "video", mime: "image/png" })).toBe(false);
    expect(isThemeBackdrop({ ...valid, kind: "image", mime: "video/mp4" })).toBe(false);
    expect(isThemeBackdrop({ ...valid, blur: 33 })).toBe(false);
    expect(isThemeBackdrop({ ...valid, extra: true })).toBe(false);
  });
});

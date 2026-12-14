import { describe, expect, it } from "vitest";
import { BROWSER_PANE_GUIDE_URI } from "./guides";
import {
  BROWSER_PANE_ENDPOINT_PATTERN,
  BROWSER_PANE_FRAME_HEADER_BYTES,
  browserPaneCssSize,
  browserPaneGuide,
  browserPaneStandingGuidance,
  decodeBrowserPaneFrame,
  encodeBrowserPaneFrameHeader,
  isAllowedBrowserPaneSubframeUrl,
  isAllowedBrowserPaneTopLevelUrl,
  isLoopbackHost,
  type BrowserPaneFrameHeader,
} from "./browser-pane";

const TOKEN = "A".repeat(43);
const ENDPOINT = `http://127.0.0.1:4242/${TOKEN}`;

/** A wire frame: encoded header followed by the given payload bytes. */
function frame(header: BrowserPaneFrameHeader, payload: number[]): Uint8Array {
  const out = new Uint8Array(BROWSER_PANE_FRAME_HEADER_BYTES + payload.length);
  out.set(encodeBrowserPaneFrameHeader(header), 0);
  out.set(payload, BROWSER_PANE_FRAME_HEADER_BYTES);
  return out;
}

describe("frame header codec", () => {
  it.each([1, 1.25, 1.5, 2])("round-trips a %s dsf header", (dsf) => {
    const header = { width: 1280, height: 800, dsf };
    const decoded = decodeBrowserPaneFrame(frame(header, [0xff, 0xd8]));
    expect(decoded?.header).toEqual(header);
  });

  it("hands back the JPEG as a view over the input, not a copy", () => {
    const bytes = frame({ width: 4, height: 2, dsf: 1 }, [0xff, 0xd8, 0xff, 0xd9]);
    const decoded = decodeBrowserPaneFrame(bytes);
    expect(decoded).not.toBeNull();
    expect(decoded!.jpeg.buffer).toBe(bytes.buffer);
    expect(decoded!.jpeg.byteOffset).toBe(BROWSER_PANE_FRAME_HEADER_BYTES);
    expect(Array.from(decoded!.jpeg)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });

  it("maps physical pixels back to CSS px through the dsf", () => {
    expect(browserPaneCssSize({ width: 2560, height: 1600, dsf: 2 })).toEqual({ width: 1280, height: 800 });
    expect(browserPaneCssSize({ width: 1600, height: 1000, dsf: 1.25 })).toEqual({ width: 1280, height: 800 });
  });

  it("rejects a frame shorter than the header, a zero dimension, or a dsf under 0.5", () => {
    expect(decodeBrowserPaneFrame(new Uint8Array(BROWSER_PANE_FRAME_HEADER_BYTES - 1))).toBeNull();
    expect(decodeBrowserPaneFrame(frame({ width: 0, height: 800, dsf: 1 }, [1]))).toBeNull();
    expect(decodeBrowserPaneFrame(frame({ width: 1280, height: 0, dsf: 1 }, [1]))).toBeNull();
    expect(decodeBrowserPaneFrame(frame({ width: 1280, height: 800, dsf: 0.49 }, [1]))).toBeNull();
    expect(decodeBrowserPaneFrame(frame({ width: 1280, height: 800, dsf: 0.5 }, [1]))).not.toBeNull();
  });
});

describe("endpoint pattern", () => {
  const re = new RegExp(BROWSER_PANE_ENDPOINT_PATTERN);
  it("accepts a loopback port with a 43-char base64url token path", () => {
    expect(re.test(ENDPOINT)).toBe(true);
    const mixed = `http://127.0.0.1:65535/${"aZ09-_".repeat(7)}a`;
    expect(re.test(mixed)).toBe(true);
  });

  it.each([
    ["a non-loopback host", `http://192.168.1.4:4242/${TOKEN}`],
    ["localhost by name", `http://localhost:4242/${TOKEN}`],
    ["https", `https://127.0.0.1:4242/${TOKEN}`],
    ["a short token", `http://127.0.0.1:4242/${"A".repeat(42)}`],
    ["a trailing path", `${ENDPOINT}/`],
  ])("rejects %s", (_label, url) => {
    expect(re.test(url)).toBe(false);
  });
});

describe("navigation allow-lists", () => {
  it.each(["http://localhost:5173/", "https://example.com/a?b=c#d", "about:blank"])(
    "top level allows %s",
    (url) => {
      expect(isAllowedBrowserPaneTopLevelUrl(url)).toBe(true);
    },
  );

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "chrome://settings",
    "devtools://devtools/bundled/inspector.html",
    "about:srcdoc",
    "data:text/html,hi",
    "blob:http://localhost/abc",
    "http://example.com/\u0000",
    "http://example.com/\n",
    "http://example.com/\u007f",
    "not a url",
    "",
  ])("top level rejects %j", (url) => {
    expect(isAllowedBrowserPaneTopLevelUrl(url)).toBe(false);
  });

  it("subframes additionally allow about:*, data: and blob:", () => {
    for (const url of ["about:srcdoc", "about:blank", "data:text/html,hi", "blob:http://localhost/abc"]) {
      expect(isAllowedBrowserPaneSubframeUrl(url)).toBe(true);
    }
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://gpu", "data:text/html,\u0001"]) {
      expect(isAllowedBrowserPaneSubframeUrl(url)).toBe(false);
    }
  });
});

describe("loopback host predicate (#1023)", () => {
  it.each([
    "localhost",
    "LOCALHOST",
    "127.0.0.1",
    "127.5.6.7",
    "::1",
    "[::1]",
  ])("accepts %j", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each([
    "",
    "example.com",
    "notlocalhost.dev",
    "localhost.example.com",
    "10.0.0.1",
    "127.0.0.256",
    "127.0.0",
    "::2",
    "fe80::1",
  ])("rejects %j", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe("standing guidance & guide (#530, #561, #1656)", () => {
  it("standing pointer is compact, keeps direct-tools-first routing, and points to omp-ui://guide/browser-pane", () => {
    const text = browserPaneStandingGuidance();
    // Cap raised 500 -> 700 (#1744): the authored-HTML boundary clause pushes every variant past 500.
    expect(text.length).toBeLessThan(700);
    expect(text).toContain("[omp-ui browser pane]");
    expect(text).toContain("installed CLIs or APIs with existing credentials");
    expect(text).toContain("do not open a service console when a local CLI/API can complete the task");
    expect(text).toContain(BROWSER_PANE_GUIDE_URI);
    expect(text).not.toContain("127.0.0.1");
    // Flag-less default stays tool-neutral (#1740 zero-unregistered-tool invariant).
    expect(text).not.toContain("omp-ui_render_html");
    expect(text).not.toContain("omp-ui_render_ui");
  });

  it("standing pointer names exactly the enabled render tools and always keeps the inline fence (#1744)", () => {
    const both = browserPaneStandingGuidance({ renderHtml: true, renderUi: true });
    expect(both).toContain("omp-ui_render_html");
    expect(both).toContain("omp-ui_render_ui");
    expect(both).toContain("not served to the pane");
    expect(both.length).toBeLessThan(700);

    const htmlOnly = browserPaneStandingGuidance({ renderHtml: true, renderUi: false });
    expect(htmlOnly).toContain("omp-ui_render_html");
    expect(htmlOnly).not.toContain("omp-ui_render_ui");
    expect(htmlOnly).toContain("not served to the pane");

    const uiOnly = browserPaneStandingGuidance({ renderHtml: false, renderUi: true });
    expect(uiOnly).toContain("omp-ui_render_ui");
    expect(uiOnly).not.toContain("omp-ui_render_html");
    expect(uiOnly).toContain("not served to the pane");

    const neither = browserPaneStandingGuidance({ renderHtml: false, renderUi: false });
    expect(neither).not.toContain("omp-ui_render");
    expect(neither).toContain("belongs inline in your reply, not served to the pane");
  });

  it("full guide names the endpoint exactly once as a string app and carries the routing + lifecycle rules", () => {
    const text = browserPaneGuide(ENDPOINT);
    expect(text.split(ENDPOINT)).toHaveLength(2);
    expect(text).toContain(`app: "${ENDPOINT}" });`);
    expect(text).not.toContain("cdp_url");
    expect(text).not.toContain("supersedes any earlier");
    expect(text).toContain("installed CLIs or APIs with existing credentials");
    expect(text).toContain(
      "Do not open a service console or begin interactive sign-in when an authenticated local CLI or API can complete the task",
    );
    expect(text).toContain(
      "Use the browser pane for pages that already exist — an external site, or an app / dev server already running in this project — plus browser state, browser-only authentication, or when the user explicitly asks to see or interact with a page",
    );
    expect(text).toContain(
      "use the pane for that authentication and then return to the CLI or API",
    );
    // Flag-less guide stays tool-neutral but keeps the authored-HTML fence (#1740, #1744).
    expect(text).toContain("not behind a throwaway http server started just to display it");
    expect(text).toContain("belongs inline in your reply");
    expect(text).not.toContain("omp-ui_render_html");
    expect(text).not.toContain("omp-ui_render_ui");
    expect(text).toContain(
      "Only `http` and `https` URLs load; a `file://` or `data:` URL never opens here, however it is reached",
    );
  });

  it("guide names exactly the enabled render tools on its inline-routing bullet (#1744)", () => {
    const both = browserPaneGuide(ENDPOINT, { renderHtml: true, renderUi: true });
    expect(both).toContain("belongs inline in the transcript");
    expect(both).toContain("Use omp-ui_render_html for it.");
    const htmlOnly = browserPaneGuide(ENDPOINT, { renderHtml: true, renderUi: false });
    expect(htmlOnly).toContain("Use omp-ui_render_html for it.");
    expect(htmlOnly).not.toContain("omp-ui_render_ui");
    // render_ui renders catalog cards, never authored HTML: the ui-only bullet
    // switches its subject to visuals instead of pointing HTML at the card tool.
    const uiOnly = browserPaneGuide(ENDPOINT, { renderHtml: false, renderUi: true });
    expect(uiOnly).toContain("Visuals you author this session");
    expect(uiOnly).toContain("omp-ui_render_ui");
    expect(uiOnly).not.toContain("HTML you author");
    expect(uiOnly).not.toContain("omp-ui_render_html");
  });
});

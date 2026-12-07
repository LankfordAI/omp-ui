import { stripRenderToolIntent, validateArtifactAuthoringSpec, type ManagedArtifactAuthoringSpec } from "./artifacts";

// Interactive HTML artifacts (issue #994, ADR-0082). Pure — no `node:` or
// Electron imports — because three places speak this one contract: main's
// HostBridge validates the `omp-ui_render_html` call, main's webview guard
// confines the guest that runs the document, and the renderer composes the
// document and renders the card from the tool call's own arguments (which omp
// persists in the session file, so a reload or a joined viewer re-renders it
// with nothing stored host-side).

/** The host tool's name: namespaced like every omp-ui host tool (ADR-0043). */
export const HTML_ARTIFACT_TOOL_NAME = "omp-ui_render_html";

/** The stage-only capture host tool (ADR-0092); referenced by the routine
 *  policy compiler, so it lives beside the render-tool name, not in
 *  host-bridge.ts (which imports routine.ts and would cycle). */
export const ARTIFACT_CAPTURE_TOOL_NAME = "omp-ui_artifact_capture";

/** The Electron partition every artifact guest runs in. No `persist:` prefix:
 *  an in-memory session, so nothing an artifact stores outlives the app. */
export const HTML_ARTIFACT_PARTITION = "omp-ui-artifacts";

/** One document's byte budget. It rides the tool call's arguments into the
 *  session file and every replay, so it is bounded like any transcript datum. */
export const HTML_ARTIFACT_MAX_BYTES = 512 * 1024;

export const HTML_ARTIFACT_TITLE_MAX = 200;

/**
 * The artifact document's URL hash is reserved for the host height channel:
 * the guest reports its content height as `#omph<cssPx>` through a
 * same-document fragment navigation, surfaced to the host as
 * `did-navigate-in-page`.
 */
export const HEIGHT_HASH_PREFIX = "#omph";

/** Inline frame height bounds in CSS px; expand-to-full-view has no inline cap. */
export const HTML_ARTIFACT_MIN_HEIGHT = 120;
export const HTML_ARTIFACT_MAX_HEIGHT = 1200;
export const HTML_ARTIFACT_DEFAULT_HEIGHT = 420;

/**
 * The artifact document's policy. Scripts and styles inline only; images,
 * fonts and media from data:/blob: only; no connect-src (default-src covers
 * fetch, XHR, WebSocket, EventSource, beacons), no frames, workers, objects,
 * forms, or base rewrites. CSP has no directive for WebRTC — the guest's
 * session closes that hole underneath (ADR-0082).
 */
export const HTML_ARTIFACT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; " +
  "frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; " +
  "base-uri 'none'; form-action 'none'";

/** The static fallback's policy: the same document with no script at all. */
export const HTML_ARTIFACT_STATIC_CSP = HTML_ARTIFACT_CSP.replace(
  "script-src 'unsafe-inline'",
  "script-src 'none'",
);

export interface HtmlArtifactArgs {
  title: string;
  html: string;
  height: number;
  artifact?: ManagedArtifactAuthoringSpec;
}

const encoder = new TextEncoder();

/** UTF-8 byte length without allocating the encoded copy for ASCII-only text. */
function utf8Length(text: string): number {
  // eslint-disable-next-line no-control-regex
  return /^[\u0000-\u007f]*$/.test(text) ? text.length : encoder.encode(text).length;
}

function clampHeight(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return HTML_ARTIFACT_DEFAULT_HEIGHT;
  return Math.round(Math.min(HTML_ARTIFACT_MAX_HEIGHT, Math.max(HTML_ARTIFACT_MIN_HEIGHT, raw)));
}

/**
 * Validates the tool's arguments. Main answers the model with the refusal
 * reason; the renderer uses the same verdict so a card never shows a document
 * the tool refused.
 */
export function parseHtmlArtifactArgs(
  raw: unknown,
): { ok: true; args: HtmlArtifactArgs } | { ok: false; reason: string } {
  const normalized = stripRenderToolIntent(raw);
  if (normalized === null || typeof normalized !== "object" || Array.isArray(normalized)) {
    return { ok: false, reason: "arguments must be an object with title and html" };
  }
  const record = normalized as Record<string, unknown>;
  for (const key of Object.keys(record)) if (!["title", "html", "height", "artifact"].includes(key)) return { ok: false, reason: `Unknown field: ${key}` };
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (title === "") return { ok: false, reason: "title must be a non-empty string" };
  if (title.length > HTML_ARTIFACT_TITLE_MAX) {
    return { ok: false, reason: `title is longer than ${HTML_ARTIFACT_TITLE_MAX} characters` };
  }
  const html = typeof record.html === "string" ? record.html : "";
  if (html.trim() === "") return { ok: false, reason: "html must be a non-empty string" };
  const bytes = utf8Length(html);
  if (bytes > HTML_ARTIFACT_MAX_BYTES) {
    return {
      ok: false,
      reason: `html is ${bytes} bytes; the limit is ${HTML_ARTIFACT_MAX_BYTES} bytes (inline your data, drop unused libraries)`,
    };
  }
  if (record.artifact !== undefined) {
    try { validateArtifactAuthoringSpec(record.artifact); }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Invalid managed artifact contract" }; }
  }
  return { ok: true, args: { title, html, height: clampHeight(record.height), ...(record.artifact !== undefined ? { artifact: record.artifact as ManagedArtifactAuthoringSpec } : {}) } };
}

/** The tool's answer to the model. Setting-free on purpose: the machine that
 *  displays the card decides whether scripts run, and for a joined tab that is
 *  the viewer, not the owner answering here. */
export function htmlArtifactResultText(args: HtmlArtifactArgs): string {
  return (
    `Rendered "${args.title}" (${utf8Length(args.html)} bytes) flush in the user's transcript, sized to its own content height. ` +
    "Its scripts run sandboxed with no network, storage, popups, forms, or navigation; " +
    "if the user turned artifact scripts off in Settings, it shows as a static document."
  );
}

/** The CSS custom properties an artifact may read, from one theme's tokens. */
export function htmlArtifactThemeCss(tokens: Readonly<Record<string, string>>, dark: boolean): string {
  const vars = Object.entries(tokens)
    .map(([name, value]) => `${name}:${value};`)
    .join("");
  return `:root{color-scheme:${dark ? "dark" : "light"};${vars}}`;
}

/**
 * The document a card displays: the CSP meta first in the head, then the
 * theme variables, then the author's bytes untouched. Ahead of the author's
 * markup, the parser hoists this head for a fragment and a full document alike
 * (a later `<html>`/`<head>` merges into the open elements), so the policy is
 * in force before any authored script runs; a parsed `<meta>` CSP cannot be
 * lifted by script.
 */
export function composeHtmlArtifactDocument(html: string, themeCss: string, scripts: boolean): string {
  const csp = scripts ? HTML_ARTIFACT_CSP : HTML_ARTIFACT_STATIC_CSP;
  // Margin reset and the auto-height stub ride scripts mode: a static
  // document keeps author margins and has no script to report with.
  const style = scripts
    ? `<style>${themeCss}html{background:var(--color-surface);color:var(--color-ink)}body{margin:0}</style>`
    : `<style>${themeCss}html{background:var(--color-surface);color:var(--color-ink)}</style>`;
  return (
    "<!doctype html><html><head>" +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    style +
    (scripts ? HEIGHT_REPORT_STUB + CLIPBOARD_WRITE_STUB : "") +
    `</head><body>${html}`
  );
}

/** The guest's auto-height reporter, composed into scripts-mode documents
 *  ahead of the author's markup (the same parser-hoisting guarantee the CSP
 *  meta relies on; inline scripts are already admitted by HTML_ARTIFACT_CSP).
 *  The channel is an address rewrite only — history.replaceState of the
 *  reserved `#omph` fragment, which crosses no origin, requests nothing, and
 *  trips no navigation guard — surfaced to the host as `did-navigate-in-page`
 *  URLs. Verified live against the confined guest on this Electron. */
const HEIGHT_REPORT_STUB =
  "<script>" +
  "// Appended by the composer when scripts run. Reports content height to the\n" +
  `// host by rewriting the address to '${HEIGHT_HASH_PREFIX}<cssPx>'.\n` +
  "(function () {\n" +
  "  var last = -1, raf = 0;\n" +
  "  function report() {\n" +
  "    raf = 0;\n" +
  "    // documentElement.scrollHeight never falls below the frame's viewport,\n" +
  "    // so it alone could only grow the frame; the <html> layout box tracks\n" +
  "    // content in both directions, and body.scrollHeight catches overflow\n" +
  "    // descendants outside its box.\n" +
  "    var h = Math.ceil(Math.max(\n" +
  "      document.documentElement.getBoundingClientRect().height,\n" +
  "      document.body ? document.body.scrollHeight : 0));\n" +
  "    if (h === last) return;\n" +
  "    last = h;\n" +
  "    // A bare location.hash write is a fragment navigation, which the guest\n" +
  "    // guard's will-navigate cancels; replaceState rewrites the address with\n" +
  "    // no navigation at all (no origin crossing, no request) and Chromium\n" +
  "    // still surfaces it to the host as did-navigate-in-page. If it ever\n" +
  "    // refuses, the frame simply keeps its last height — graceful degrade.\n" +
  `    try { history.replaceState(null, '', '${HEIGHT_HASH_PREFIX}' + h); } catch (e) {}\n` +
  "  }\n" +
  "  function schedule() { if (!raf) raf = requestAnimationFrame(report); }\n" +
  "  var ro = new ResizeObserver(schedule);\n" +
  "  ro.observe(document.documentElement);\n" +
  "  if (document.body) ro.observe(document.body);\n" +
  "  window.addEventListener('resize', schedule);\n" +
  "  window.addEventListener('load', report);\n" +
  "  report();\n" +
  "})();" +
  "</script>";

/** Write-only navigator.clipboard.writeText shim for scripts-mode guests
 *  (issue #1324, ADR-0082). A data: URL has an opaque origin and
 *  isSecureContext === false, so Chromium omits navigator.clipboard.
 *  Gated on navigator.userActivation.isActive; clipboard reads remain
 *  unavailable. */
const CLIPBOARD_WRITE_STUB =
  "<script>" +
  "(function () {\n" +
  "  if (navigator.clipboard) return;\n" +
  "  function writeText(text) {\n" +
  "    if (arguments.length < 1) {\n" +
  "      return Promise.reject(new TypeError(\"Failed to execute 'writeText' on 'Clipboard': 1 argument required, but only 0 present.\"));\n" +
  "    }\n" +
  "    if (navigator.userActivation && !navigator.userActivation.isActive) {\n" +
  "      return Promise.reject(new DOMException(\"Clipboard write requires user activation.\", \"NotAllowedError\"));\n" +
  "    }\n" +
  "    var value;\n" +
  "    try {\n" +
  "      value = \"\" + text;\n" +
  "    } catch (err) {\n" +
  "      return Promise.reject(err);\n" +
  "    }\n" +
  "    var wrote = false;\n" +
  "    function onCopy(e) {\n" +
  "      if (!e.clipboardData) return;\n" +
  "      e.preventDefault();\n" +
  "      e.stopImmediatePropagation();\n" +
  "      e.clipboardData.setData(\"text/plain\", value);\n" +
  "      wrote = true;\n" +
  "    }\n" +
  "    window.addEventListener(\"copy\", onCopy, true);\n" +
  "    var ok = false;\n" +
  "    try {\n" +
  "      ok = document.execCommand(\"copy\");\n" +
  "    } catch (err) {\n" +
  "      return Promise.reject(err);\n" +
  "    } finally {\n" +
  "      window.removeEventListener(\"copy\", onCopy, true);\n" +
  "    }\n" +
  "    if (ok && wrote) return Promise.resolve();\n" +
  "    return Promise.reject(new DOMException(\"Clipboard write failed.\", \"NotAllowedError\"));\n" +
  "  }\n" +
  "  try {\n" +
  "    Object.defineProperty(navigator, \"clipboard\", {\n" +
  "      configurable: true,\n" +
  "      enumerable: true,\n" +
  "      value: Object.freeze({ writeText: writeText }),\n" +
  "    });\n" +
  "  } catch (e) {}\n" +
  "})();" +
  "</script>";

/** The guest's one URL: the composed document as a base64 data: URL. A data:
 *  document is an opaque origin with no host to reach back to. */
export function htmlArtifactDataUrl(document: string): string {
  const bytes = encoder.encode(document);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:text/html;charset=utf-8;base64,${btoa(binary)}`;
}

/**
 * The guest session's request filter: only the document itself and the
 * data:/blob:/about: resources CSP already admits may load. Everything else is
 * cancelled at the network layer even if CSP were bypassed.
 */
export function isHtmlArtifactRequestAllowed(url: string): boolean {
  return /^(?:data|blob|about):/i.test(url);
}

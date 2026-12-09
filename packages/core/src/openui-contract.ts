import { stripRenderToolIntent, validateArtifactAuthoringSpec, type ManagedArtifactAuthoringSpec } from "./artifacts";

// OpenUI inline generative UI contract (issue #1584, ADR-0106).
// Pure — ZERO third-party or `node:` imports — so the renderer entry chunk
// can import constants, arg validation, and streaming extraction without
// pulling `@openuidev/*` or `zod` into the initial bundle.

/** Namespaced host tool name for inline OpenUI Lang cards (ADR-0043, ADR-0106). */
export const OPENUI_TOOL_NAME = "omp-ui_render_ui";

/** On-demand read-only host URI serving the hardened OpenUI component spec. */
export const OPENUI_SPEC_URI = "omp-ui://openui/spec";

/** Resource path beneath `omp-ui://` for the OpenUI component spec. */
export const OPENUI_SPEC_RESOURCE_PATH = "openui/spec";

/** Prefix beneath `omp-ui://` for on-demand OpenUI spec sections (#1660). */
export const OPENUI_SPEC_SECTION_PREFIX = "openui/spec/";

/** On-demand sub-section slugs beneath `omp-ui://openui/spec/<section>` (#1660). */
export const OPENUI_SPEC_SECTIONS = [
  "cards",
  "forms",
  "functions",
  "artifacts",
  "examples",
] as const;
export type OpenUiSpecSection = (typeof OPENUI_SPEC_SECTIONS)[number];

const OPENUI_SPEC_SECTION_SET: ReadonlySet<string> = new Set(OPENUI_SPEC_SECTIONS);

/** Full host URI for one on-demand OpenUI spec section. */
export function openUiSpecSectionUri(section: OpenUiSpecSection): string {
  return `${OPENUI_SPEC_URI}/${section}`;
}

/** Resource path beneath `omp-ui://` for one on-demand OpenUI spec section. */
export function openUiSpecSectionResourcePath(section: OpenUiSpecSection): string {
  return `${OPENUI_SPEC_SECTION_PREFIX}${section}`;
}

/**
 * Parses a host-URI resource path (already stripped of query string) for
 * `openui/spec` or `openui/spec/<section>`.
 * Returns:
 * - `null` when the path is outside the `openui/spec` namespace.
 * - `{ kind: "core" }` for exact `openui/spec`.
 * - `{ kind: "section", slug, known }` for `openui/spec/<slug>` (`known` is
 *   `null` for empty, trailing-slash, nested, or unknown slugs).
 */
export function parseOpenUiSpecResourcePath(
  resourcePath: string,
): { kind: "core" } | { kind: "section"; slug: string; known: OpenUiSpecSection | null } | null {
  if (resourcePath === OPENUI_SPEC_RESOURCE_PATH) {
    return { kind: "core" };
  }
  if (!resourcePath.startsWith(OPENUI_SPEC_SECTION_PREFIX)) {
    return null;
  }
  const slug = resourcePath.slice(OPENUI_SPEC_SECTION_PREFIX.length);
  const known = OPENUI_SPEC_SECTION_SET.has(slug) ? (slug as OpenUiSpecSection) : null;
  return { kind: "section", slug, known };
}

/** One program's UTF-8 byte budget (persisted in session files & replays). */
export const OPENUI_MAX_BYTES = 128 * 1024;

/** Maximum trimmed character length for the optional accessible title. */
export const OPENUI_TITLE_MAX = 200;

export interface OpenUiArgs {
  title?: string;
  ui: string;
  artifact?: ManagedArtifactAuthoringSpec;
}

const encoder = new TextEncoder();

/** UTF-8 byte length without allocating the encoded copy for ASCII-only text. */
function utf8Length(text: string): number {
  // eslint-disable-next-line no-control-regex
  return /^[\u0000-\u007f]*$/.test(text) ? text.length : encoder.encode(text).length;
}

const LEADING_FENCE_RE = /^\s*```/;
const TRAILING_FENCE_RE = /```\s*$/;
const CLOUD_MARKER_RE = /^\s*\]\]>openui:/m;

/**
 * Validates the `omp-ui_render_ui` arguments. Main answers the model with the
 * refusal reason; the renderer uses the same contract so a card never displays
 * an argument shape the host refused.
 */
export function parseOpenUiArgs(
  raw: unknown,
): { ok: true; args: OpenUiArgs } | { ok: false; reason: string } {
  const normalized = stripRenderToolIntent(raw);
  if (normalized === null || typeof normalized !== "object" || Array.isArray(normalized)) {
    return { ok: false, reason: "arguments must be an object with ui and optional title" };
  }
  const record = normalized as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "ui" && key !== "title" && key !== "artifact") {
      return { ok: false, reason: `Unknown field: ${key}` };
    }
  }

  let title: string | undefined;
  if (record.title !== undefined) {
    if (typeof record.title !== "string") {
      return { ok: false, reason: "title must be a non-empty string" };
    }
    const trimmed = record.title.trim();
    if (trimmed === "") {
      return { ok: false, reason: "title must be a non-empty string" };
    }
    if (trimmed.length > OPENUI_TITLE_MAX) {
      return { ok: false, reason: `title is longer than ${OPENUI_TITLE_MAX} characters` };
    }
    title = trimmed;
  }

  if (typeof record.ui !== "string" || record.ui.trim() === "") {
    return { ok: false, reason: "ui must be a non-empty string" };
  }
  const ui = record.ui;
  const bytes = utf8Length(ui);
  if (bytes > OPENUI_MAX_BYTES) {
    return {
      ok: false,
      reason: `ui is ${bytes} bytes; the limit is ${OPENUI_MAX_BYTES} bytes`,
    };
  }
  if (LEADING_FENCE_RE.test(ui) || TRAILING_FENCE_RE.test(ui)) {
    return { ok: false, reason: "Pass raw OpenUI Lang statements without markdown code fences." };
  }
  if (CLOUD_MARKER_RE.test(ui)) {
    return { ok: false, reason: "Pass plain OpenUI Lang 1.0 statements without protocol markers." };
  }

  let artifact: ManagedArtifactAuthoringSpec | undefined;
  if (record.artifact !== undefined) {
    try {
      validateArtifactAuthoringSpec(record.artifact);
      artifact = record.artifact;
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : "Invalid managed artifact contract" };
    }
  }
  return {
    ok: true,
    args: {
      ...(title !== undefined ? { title } : {}),
      ui,
      ...(artifact !== undefined ? { artifact } : {}),
    },
  };
}

/** Best-effort extractor for live toolcall_delta partial args; never throws. */
export function extractStreamingOpenUi(raw: unknown): { title: string | null; ui: string | null } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { title: null, ui: null };
  }
  const record = raw as Record<string, unknown>;
  const title =
    typeof record.title === "string" && record.title.trim().length > 0
      ? record.title.trim()
      : null;
  const ui = typeof record.ui === "string" && record.ui.length > 0 ? record.ui : null;
  return { title, ui };
}

/** Concise confirmation text returned to the model after validation succeeds. */
export function openUiResultText(args: OpenUiArgs, warningCount: number): string {
  const bytes = utf8Length(args.ui);
  const label = args.title !== undefined ? `"${args.title}"` : "OpenUI card";
  const warningNote =
    warningCount > 0
      ? ` (${warningCount} parser ${warningCount === 1 ? "warning" : "warnings"})`
      : "";
  return `Rendered ${label} (${bytes} bytes) inline in the transcript${warningNote}.`;
}

import { z } from "zod";

// Shared Firefox Companion wire & domain contract (issue #1862).
// Pure — zero Node or Electron imports (ADR-0002): shared by @omp-ui/core,
// @omp-ui/firefox-companion, and @omp-ui/desktop (main + renderer).

export const FIREFOX_TOOL_NAME = "omp-ui_firefox";
export const FIREFOX_PROTOCOL_VERSION = 1;
export const FIREFOX_WS_PATH = "/firefox/v1";
export const FIREFOX_EXTENSION_ID = "firefox-companion@lankford.ai";
export const FIREFOX_AMO_API_URL = `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(FIREFOX_EXTENSION_ID)}/`;

export const FIREFOX_LIMITS = {
  maxHandleChars: 128,
  maxUrlChars: 4096,
  maxValueChars: 4096,
  maxReasonChars: 240,
  maxScrollDelta: 2000,
  maxControlPayloadBytes: 256 * 1024,
  maxImagePayloadBytes: 2 * 1024 * 1024,
  maxSnapshotNodes: 500,
  maxSnapshotBytes: 32 * 1024,
  maxNativeDepth: 12,
  maxNativeNodes: 200,
  maxPreviewLongEdgePx: 1280,
  previewJpegQuality: 75,
  inviteTtlMs: 2 * 60 * 1000,
  handshakeTimeoutMs: 10 * 1000,
  maxPreAuthPeers: 8,
  maxAuthFailuresPerMinute: 5,
  heartbeatIntervalMs: 5 * 1000,
  heartbeatTimeoutMs: 15 * 1000,
  readTimeoutMs: 5 * 1000,
  actionTimeoutMs: 10 * 1000,
  nativeTimeoutMs: 3 * 1000,
  nativeGrantTtlMs: 60 * 1000,
  unusedGrantTtlMs: 5 * 60 * 1000,
  viewLeaseRenewMs: 1_000,
  viewLeaseTtlMs: 3_000,
} as const;

export const FIREFOX_FRAME_MAGIC = 0x4646;
export const FIREFOX_FRAME_VERSION = 1;
export const FIREFOX_FRAME_HEADER_BYTES = 32;

export const firefoxAccessSchema = z.enum(["view", "interact"]);
export type FirefoxAccess = z.infer<typeof firefoxAccessSchema>;

export const firefoxPhaseSchema = z.enum([
  "unpaired",
  "offline",
  "choosing",
  "watching",
  "acting",
  "paused",
  "handoff",
  "native",
  "revoked",
  "error",
]);
export type FirefoxPhase = z.infer<typeof firefoxPhaseSchema>;

export const firefoxErrorCodeSchema = z.enum([
  "not_shared",
  "offline",
  "busy",
  "stale",
  "permission_required",
  "handoff_required",
  "unsupported",
  "outcome_unknown",
]);
export type FirefoxErrorCode = z.infer<typeof firefoxErrorCodeSchema>;

const opaqueHandleSchema = z.string().min(1).max(FIREFOX_LIMITS.maxHandleChars);
const urlStringSchema = z.string().min(1).max(FIREFOX_LIMITS.maxUrlChars);
const valueStringSchema = z.string().max(FIREFOX_LIMITS.maxValueChars);
const reasonStringSchema = z.string().min(1).max(FIREFOX_LIMITS.maxReasonChars);
const scrollDeltaSchema = z
  .number()
  .int()
  .min(-FIREFOX_LIMITS.maxScrollDelta)
  .max(FIREFOX_LIMITS.maxScrollDelta);

export const firefoxKeySchema = z.enum(["Enter", "Escape", "ArrowUp", "ArrowDown"]);
export type FirefoxKey = z.infer<typeof firefoxKeySchema>;

export const firefoxOwnerSchema = z
  .object({
    tabId: opaqueHandleSchema,
    runtimeKey: opaqueHandleSchema,
  })
  .strict();
export type FirefoxOwner = z.infer<typeof firefoxOwnerSchema>;

export const firefoxTargetSchema = z
  .object({
    profile: opaqueHandleSchema,
    connection: opaqueHandleSchema,
    grant: opaqueHandleSchema,
    tab: opaqueHandleSchema,
    document: opaqueHandleSchema,
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type FirefoxTarget = z.infer<typeof firefoxTargetSchema>;

export const firefoxActionSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("state") }).strict(),
  z.object({ op: z.literal("tabs") }).strict(),
  z.object({ op: z.literal("pause") }).strict(),
  z.object({ op: z.literal("open"), url: urlStringSchema, context: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("navigate"), tab: opaqueHandleSchema, url: urlStringSchema }).strict(),
  z.object({ op: z.literal("snapshot"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("screenshot"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("back"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("forward"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("reload"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("close"), tab: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("click"), ref: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("fill"), ref: opaqueHandleSchema, value: valueStringSchema }).strict(),
  z.object({ op: z.literal("select"), ref: opaqueHandleSchema, value: valueStringSchema }).strict(),
  z.object({ op: z.literal("key"), ref: opaqueHandleSchema, key: firefoxKeySchema }).strict(),
  z
    .object({
      op: z.literal("scroll"),
      tab: opaqueHandleSchema,
      dy: scrollDeltaSchema,
      ref: opaqueHandleSchema.optional(),
    })
    .strict(),
  z.object({ op: z.literal("handoff"), tab: opaqueHandleSchema, reason: reasonStringSchema }).strict(),
  z.object({ op: z.literal("extension_open"), extension: opaqueHandleSchema }).strict(),
  z.object({ op: z.literal("extension_snapshot") }).strict(),
  z.object({ op: z.literal("extension_press"), ref: opaqueHandleSchema }).strict(),
  z
    .object({ op: z.literal("extension_fill"), ref: opaqueHandleSchema, value: valueStringSchema })
    .strict(),
]);

export type FirefoxAction = z.infer<typeof firefoxActionSchema>;

export type ParseFirefoxActionResult =
  | { ok: true; action: FirefoxAction }
  | { ok: false; error: string };

/**
 * Strictly validate an arbitrary tool input against the exact FirefoxAction union.
 * Rejects unknown keys, invalid enums, empty handles, and out-of-range values.
 */
export function parseFirefoxAction(raw: unknown): ParseFirefoxActionResult {
  const parsed = firefoxActionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return {
      ok: false,
      error: `Invalid omp-ui_firefox arguments (${path}${issue?.message ?? "schema validation failed"}).`,
    };
  }
  return { ok: true, action: parsed.data };
}

export const firefoxEnvelopeKindSchema = z.enum([
  "inventory",
  "share",
  "command",
  "reply",
  "change",
  "preview",
  "pause",
  "revoke",
  "ping",
  "pong",
]);
export type FirefoxEnvelopeKind = z.infer<typeof firefoxEnvelopeKindSchema>;

export const firefoxEnvelopeSchema = z
  .object({
    v: z.literal(FIREFOX_PROTOCOL_VERSION),
    kind: firefoxEnvelopeKindSchema,
    id: opaqueHandleSchema,
    connection: opaqueHandleSchema,
    grant: opaqueHandleSchema.optional(),
    target: firefoxTargetSchema.optional(),
    body: z.record(z.string(), z.unknown()),
  })
  .strict();
export type FirefoxEnvelope = z.infer<typeof firefoxEnvelopeSchema>;

export function parseFirefoxEnvelope(raw: unknown): FirefoxEnvelope | null {
  const parsed = firefoxEnvelopeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * 32-byte big-endian Firefox preview frame header:
 * - u16 magic (0x4646)
 * - u16 version (1)
 * - u16 width
 * - u16 height
 * - 16-byte random view UUID
 * - u32 revision
 * - u32 sequence
 */
export interface FirefoxFrameHeader {
  width: number;
  height: number;
  viewId: Uint8Array;
  revision: number;
  sequence: number;
  dsf: 1;
}

export function encodeFirefoxFrameHeader(h: Omit<FirefoxFrameHeader, "dsf">): Uint8Array {
  if (h.viewId.length !== 16) {
    throw new Error("FirefoxFrameHeader viewId must be exactly 16 bytes");
  }
  const out = new Uint8Array(FIREFOX_FRAME_HEADER_BYTES);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint16(0, FIREFOX_FRAME_MAGIC, false);
  view.setUint16(2, FIREFOX_FRAME_VERSION, false);
  view.setUint16(4, Math.max(0, Math.min(0xffff, Math.round(h.width))), false);
  view.setUint16(6, Math.max(0, Math.min(0xffff, Math.round(h.height))), false);
  out.set(h.viewId, 8);
  view.setUint32(24, h.revision >>> 0, false);
  view.setUint32(28, h.sequence >>> 0, false);
  return out;
}

export function decodeFirefoxFrame(
  bytes: Uint8Array,
): { header: FirefoxFrameHeader; jpeg: Uint8Array } | null {
  if (bytes.length < FIREFOX_FRAME_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(0, false);
  const version = view.getUint16(2, false);
  if (magic !== FIREFOX_FRAME_MAGIC || version !== FIREFOX_FRAME_VERSION) return null;
  const width = view.getUint16(4, false);
  const height = view.getUint16(6, false);
  if (width === 0 || height === 0) return null;
  const viewId = bytes.subarray(8, 24);
  const revision = view.getUint32(24, false);
  const sequence = view.getUint32(28, false);
  const jpeg = bytes.subarray(FIREFOX_FRAME_HEADER_BYTES);
  if (jpeg.length === 0 || jpeg.length > FIREFOX_LIMITS.maxImagePayloadBytes) return null;
  return {
    header: { width, height, viewId, revision, sequence, dsf: 1 },
    jpeg,
  };
}

export function firefoxViewIdsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== 16 || b.length !== 16) return false;
  let diff = 0;
  for (let i = 0; i < 16; i += 1) {
    diff |= (a[i] as number) ^ (b[i] as number);
  }
  return diff === 0;
}

/**
 * Validate a web URL for Firefox Companion navigation/creation:
 * - Only http: and https:
 * - No embedded username/password
 * - Rejects loopback unless explicitly allowed by an exact origin list
 * - Always rejects blocked local control ports (e.g. omp-ui companion/CDP/remote ports)
 */
export function validateFirefoxWebUrl(
  rawUrl: string,
  opts?: {
    allowedLoopbackOrigins?: ReadonlySet<string>;
    blockedPorts?: ReadonlySet<number>;
  },
): { ok: true; url: string; origin: string } | { ok: false; reason: string } {
  if (rawUrl.length === 0 || rawUrl.length > FIREFOX_LIMITS.maxUrlChars) {
    return { ok: false, reason: "URL length out of bounds." };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `Disallowed URL scheme: ${parsed.protocol}` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "URLs with embedded credentials are not allowed." };
  }
  const hostname = parsed.hostname.toLowerCase();
  const unbracketed = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const bareHost = unbracketed.replace(/\.+$/, "");
  const isLoopback =
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost === "0.0.0.0" ||
    bareHost === "::" ||
    bareHost === "::1" ||
    bareHost.startsWith("127.") ||
    bareHost.startsWith("::ffff:127.") ||
    bareHost.startsWith("::ffff:7f") ||
    bareHost === "::ffff:0.0.0.0" ||
    bareHost === "::ffff:0:0";
  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : parsed.protocol === "https:"
      ? 443
      : 80;
  if (isLoopback) {
    if (opts?.blockedPorts?.has(port)) {
      return { ok: false, reason: "Local control endpoint ports are never allowed." };
    }
    if (!opts?.allowedLoopbackOrigins?.has(parsed.origin)) {
      return { ok: false, reason: "Loopback origin is not explicitly shared for this grant." };
    }
  }
  return { ok: true, url: parsed.toString(), origin: parsed.origin };
}

/**
 * Validate a Firefox extension origin (moz-extension://<uuid>) for WebSocket upgrade filtering.
 */
export function isValidFirefoxExtensionOrigin(origin: string | undefined): boolean {
  if (typeof origin !== "string") return false;
  return /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    origin,
  );
}

/**
 * Validate an AMO API v5 listing response for the exact Companion add-on ID.
 */
export function validateAmoListingResponse(raw: unknown): {
  ok: true;
  guid: string;
  listingUrl: string;
} | { ok: false; reason: string } {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, reason: "Invalid AMO response." };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.guid !== FIREFOX_EXTENSION_ID) {
    return { ok: false, reason: "AMO response GUID does not match Firefox Companion." };
  }
  if (typeof rec.url !== "string") {
    return { ok: false, reason: "AMO response missing listing URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(rec.url);
  } catch {
    return { ok: false, reason: "Invalid AMO listing URL." };
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "addons.mozilla.org") {
    return { ok: false, reason: "AMO listing URL must be HTTPS on addons.mozilla.org." };
  }
  return { ok: true, guid: FIREFOX_EXTENSION_ID, listingUrl: parsed.toString() };
}

export interface FirefoxToolResponse {
  status: "ok" | "error";
  error?: FirefoxErrorCode;
  message?: string;
  phase?: FirefoxPhase;
  target?: FirefoxTarget;
  observed?: Record<string, unknown>;
  nextActions?: string[];
}

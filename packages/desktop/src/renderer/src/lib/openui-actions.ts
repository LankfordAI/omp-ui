import type { SessionSummary } from "@omp-ui/core/types";
import type { ToolItem } from "./transcript";
import type { RpcTabState } from "../store/types";

/** Maximum UTF-8 byte length for a formatted OpenUI action prompt. */
export const OPENUI_ACTION_PROMPT_MAX_BYTES = 32 * 1024;

export interface OpenUiActionDispatchInput {
  tabId?: string;
  isGuest?: boolean;
  isStreaming: boolean;
  itemStatus: ToolItem["status"];
  sending: boolean;
  record?: Pick<SessionSummary, "mode" | "live" | "modelHold">;
  rpc?: Pick<
    RpcTabState,
    "status" | "busy" | "extensionQueue" | "approvalPrompt" | "planReview" | "planDeferred"
  >;
  exited?: boolean;
}

export type OpenUiActionDispatchVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Checks whether an OpenUI `@ToAssistant` (`ContinueConversation`) action may
 * be dispatched into the live session right now.
 */
export function canDispatchOpenUiAction(input: OpenUiActionDispatchInput): OpenUiActionDispatchVerdict {
  if (input.isGuest === true) {
    return { ok: false, reason: "Interactive artifact actions are read-only for guests." };
  }
  if (input.tabId === undefined) {
    return { ok: false, reason: "Actions are unavailable in read-only transcripts." };
  }
  if (input.isStreaming || input.itemStatus !== "done") {
    return { ok: false, reason: "Wait for this card to finish rendering." };
  }
  if (input.record?.mode !== "rpc-ui" || input.record.live !== "live" || input.exited === true) {
    return { ok: false, reason: "Resume this session to interact with this card." };
  }
  if (input.rpc?.status !== "ready" || input.rpc.busy === true) {
    return { ok: false, reason: "Wait for the current turn to finish before sending an action." };
  }
  if (input.record.modelHold != null) {
    return { ok: false, reason: "This session is waiting on a model hold." };
  }
  const hasBlockingPlanReview = input.rpc.planReview != null && input.rpc.planDeferred !== true;
  if (
    input.rpc.extensionQueue.length > 0 ||
    input.rpc.approvalPrompt !== null ||
    hasBlockingPlanReview
  ) {
    return { ok: false, reason: "Resolve the active prompt or review before interacting with this card." };
  }
  if (input.sending) {
    return { ok: false, reason: "Sending previous action..." };
  }
  return { ok: true };
}

export interface OpenUiActionEventLike {
  humanFriendlyMessage?: string;
  params?: Record<string, unknown>;
  formName?: string;
  formState?: Record<string, unknown>;
}

const encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  // Binary-search the longest UTF-16 prefix (respecting surrogate pairs) within maxBytes.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  // Avoid splitting a surrogate pair.
  if (lo > 0) {
    const code = text.charCodeAt(lo - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      lo -= 1;
    }
  }
  return text.slice(0, lo);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unwrapFormFieldEnvelope(value: unknown): unknown {
  if (isPlainRecord(value) && "value" in value && "componentType" in value && Object.keys(value).length <= 3) {
    return value.value;
  }
  return value;
}

function unwrapFormMap(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    out[key] = unwrapFormFieldEnvelope(val);
  }
  return out;
}

function extractSubmittedFormValues(
  formName: string | undefined,
  formState: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
  if (!isPlainRecord(formState)) return null;

  if (typeof formName === "string" && formName.trim() !== "") {
    const scoped = formState[formName];
    if (isPlainRecord(scoped)) {
      const unwrapped = unwrapFormMap(scoped);
      return Object.keys(unwrapped).length > 0 ? unwrapped : null;
    }
  }

  const combined: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(formState)) {
    if (isPlainRecord(val)) {
      if ("value" in val && "componentType" in val && Object.keys(val).length <= 3) {
        combined[key] = val.value;
      } else {
        const nested = unwrapFormMap(val);
        if (Object.keys(nested).length > 0) {
          combined[key] = nested;
        }
      }
    } else if (val !== undefined) {
      combined[key] = val;
    }
  }
  return Object.keys(combined).length > 0 ? combined : null;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const TRUNCATION_MARKER = "\n...[truncated]\n```";

/**
 * Formats an OpenUI `@ToAssistant` action event into a concise, structured
 * prompt string capped at `OPENUI_ACTION_PROMPT_MAX_BYTES` (32 KiB).
 */
export function formatOpenUiActionPrompt(event: OpenUiActionEventLike): string {
  const headline =
    event.humanFriendlyMessage?.trim() ||
    (typeof event.params?.message === "string" ? event.params.message.trim() : "") ||
    "Continue";

  const sections: string[] = [headline];

  if (event.params?.context !== undefined) {
    sections.push(`Context:\n\`\`\`json\n${safeJsonStringify(event.params.context)}\n\`\`\``);
  }

  const submitted = extractSubmittedFormValues(event.formName, event.formState);
  if (submitted !== null) {
    const label = event.formName ? `Submitted values (${event.formName}):` : "Submitted values:";
    sections.push(`${label}\n\`\`\`json\n${safeJsonStringify(submitted)}\n\`\`\``);
  }

  const full = sections.join("\n\n");
  if (utf8ByteLength(full) <= OPENUI_ACTION_PROMPT_MAX_BYTES) {
    return full;
  }

  const markerBytes = utf8ByteLength(TRUNCATION_MARKER);
  const budget = Math.max(0, OPENUI_ACTION_PROMPT_MAX_BYTES - markerBytes);
  return `${truncateUtf8(full, budget)}${TRUNCATION_MARKER}`;
}

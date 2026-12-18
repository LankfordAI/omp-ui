/**
 * Control-frame grammar, isolated from rpc/codec.ts so the web build (no node
 * globals) can import it — codec.ts itself references Buffer and belongs to
 * the node side.
 */
import { isObject } from "../guards";

/** A parsed NDJSON record; every field stays `unknown` until normalized. */
export type WireRecord = Record<string, unknown>;

/**
 * The control frames omp-ui answers or settles on, discriminated. Agent-event
 * frames (token_path, tool_execution_*, session_info_update, ...) are NOT
 * control frames: they flow to the transcript reducer with their fields left
 * `unknown` for the per-domain parsers. `null` never throws — a non-object or
 * an unknown type is simply not a control frame (the same tolerant posture as
 * the reassembler's callers).
 */
export type RpcControlFrame =
  | { kind: "response"; id: unknown; success: unknown; data: unknown; error: unknown; frame: WireRecord }
  | { kind: "ready"; frame: WireRecord }
  | { kind: "omp_ui_error"; message: string; failedModel?: string; frame: WireRecord }
  | { kind: "ext_request"; id: unknown; method: unknown; frame: WireRecord }
  | { kind: "ext_response"; id: unknown; value: unknown; frame: WireRecord }
  | { kind: "host_tool_call"; id: unknown; frame: WireRecord }
  | { kind: "host_tool_cancel"; id: unknown; frame: WireRecord }
  | { kind: "host_uri_request"; id: unknown; frame: WireRecord }
  | { kind: "host_uri_cancel"; id: unknown; frame: WireRecord };

/**
 * One normalization of the control-frame grammar, shared by the renderer's
 * frame reducer, the plan gate, and the hibernation probe (each kept a
 * private copy of these field tests). The original `frame` rides along:
 * payload internals stay `unknown` into the existing per-domain parsers, so
 * nothing here assumes upstream OMP changes.
 */
export function normalizeControlFrame(wire: unknown): RpcControlFrame | null {
  if (!isObject(wire)) return null;
  const frame: WireRecord = wire;
  switch (frame.type) {
    case "response":
      return {
        kind: "response",
        id: frame.id,
        success: frame.success,
        data: frame.data,
        error: frame.error,
        frame,
      };
    case "ready":
      return { kind: "ready", frame };
    case "omp_ui_error":
      return {
        kind: "omp_ui_error",
        message: typeof frame.message === "string" ? frame.message : "omp rpc error",
        // Issue #774: main stamps the model omp could not restore; the field
        // rides only when it is a usable non-empty string.
        ...(typeof frame.failedModel === "string" && frame.failedModel !== ""
          ? { failedModel: frame.failedModel }
          : {}),
        frame,
      };
    case "extension_ui_request":
      return { kind: "ext_request", id: frame.id, method: frame.method, frame };
    case "extension_ui_response":
      return { kind: "ext_response", id: frame.id, value: frame.value, frame };
    case "host_tool_call":
      return { kind: "host_tool_call", id: frame.id, frame };
    case "host_tool_cancel":
      return { kind: "host_tool_cancel", id: frame.id, frame };
    case "host_uri_request":
      return { kind: "host_uri_request", id: frame.id, frame };
    case "host_uri_cancel":
      return { kind: "host_uri_cancel", id: frame.id, frame };
    default:
      return null;
  }
}

/**
 * Extracts the active `provider/id` model from an RPC frame when present (#1329):
 * `config_update` carries `frame.model`, and successful `get_state` / `set_model`
 * responses carry `frame.data.model` or `frame.data` respectively.
 */
export function observedFrameModel(frame: WireRecord): string | null {
  const pick = (candidate: unknown): string | null => {
    if (!isObject(candidate)) return null;
    const provider = typeof candidate.provider === "string" ? candidate.provider.trim() : "";
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    return provider !== "" && id !== "" ? `${provider}/${id}` : null;
  };
  if (frame.type === "config_update") return pick(frame.model);
  if (frame.type === "response" && frame.success !== false) {
    if (frame.command === "set_model") return pick(frame.data);
    if (frame.command === "get_state" && isObject(frame.data)) {
      return pick(frame.data.model);
    }
  }
  return null;
}

/**
 * Extracts the active thinking level from an RPC frame when present (#1505):
 * `config_update` carries `frame.thinkingLevel`, and successful `get_state`,
 * `set_model`, or `set_thinking_level` responses carry `frame.data.thinkingLevel`
 * (or `frame.data.level` for `set_thinking_level`).
 */
export function observedFrameThinkingLevel(frame: WireRecord): string | null {
  const pick = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed !== "" ? trimmed : null;
  };
  if (frame.type === "config_update") {
    return pick(frame.thinkingLevel);
  }
  if (frame.type === "response" && frame.success !== false && isObject(frame.data)) {
    if (frame.command === "set_thinking_level") {
      return pick(frame.data.thinkingLevel) ?? pick(frame.data.level);
    }
    if (frame.command === "get_state" || frame.command === "set_model") {
      return pick(frame.data.thinkingLevel);
    }
  }
  return null;
}
function sessionIdFromFrameFields(sessionId: unknown, sessionFile: unknown): string | null {
  if (typeof sessionId === "string") {
    const trimmed = sessionId.trim();
    if (trimmed !== "") return trimmed;
  }
  if (typeof sessionFile === "string") return sessionIdFromSessionFile(sessionFile);
  return null;
}

function sessionIdFromSessionFile(filePath: string): string | null {
  if (filePath === "") return null;
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  let name = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  if (name.endsWith(".gz")) name = name.slice(0, -3);
  if (name.endsWith(".jsonl")) name = name.slice(0, -6);
  const underscore = name.lastIndexOf("_");
  if (underscore === -1) return null;
  const id = name.slice(underscore + 1);
  return id === "" ? null : id;
}

/**
 * Extracts the observed session identity from an RPC frame when present:
 * session lifecycle events carry `sessionId`, and successful session-switching
 * responses carry it on `frame.data` (falling back to `sessionFile`).
 */
export function observedFrameSessionId(frame: WireRecord): string | null {
  if (
    frame.type === "session_info_update" ||
    frame.type === "config_update" ||
    frame.type === "session_switch"
  ) {
    return sessionIdFromFrameFields(frame.sessionId, frame.sessionFile);
  }
  if (
    frame.type === "response" &&
    frame.success !== false &&
    isObject(frame.data) &&
    typeof frame.command === "string" &&
    (frame.command === "get_state" ||
      frame.command === "branch" ||
      frame.command === "fork" ||
      frame.command === "new_session" ||
      frame.command === "switch_session")
  ) {
    return sessionIdFromFrameFields(frame.data.sessionId, frame.data.sessionFile);
  }
  return null;
}

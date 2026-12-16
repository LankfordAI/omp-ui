import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { dirname } from "node:path";
import { isObject } from "../guards";
import { parseHostToolCall, parseHostToolCancel } from "../host-bridge";
import type { RpcFrame } from "../rpc/codec";
import type { AgentLaunch } from "./launch";
import { agentTools, parseAgentTool } from "./tools";

/** One native turn. No command passthrough, even after registration. */
export class AgentRail {
  #expected: { id: string; command: string } | null = null;
  #timer?: NodeJS.Timeout;
  #started = false;
  #verified = false;
  #prompted = false;
  #pending = new Set<string>();
  #calls = 0;

  constructor(
    private readonly launch: AgentLaunch,
    private readonly write: (command: RpcFrame) => boolean,
    private readonly fail: (reason: string) => void,
  ) {}

  get ready(): boolean {
    return this.#verified && !this.#prompted;
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#verified = false;
    this.#pending.clear();
  }

  start(): boolean {
    this.#started = true;
    return this.#request("negotiate_protocol", { protocolVersion: 2 });
  }

  #reject(reason: string): false {
    this.fail(`Agent isolation: ${reason}`);
    return false;
  }

  #request(command: string, args: object): boolean {
    const id = randomUUID();
    this.#expected = { id, command };
    this.#timer = setTimeout(() => this.#reject(`${command} timeout`), 10_000);
    return this.write({ type: command, id, ...args }) || this.#reject(`${command} write failed`);
  }

  send(command: object): boolean {
    if (!isObject(command)) return false;
    if (command.type === "prompt" && this.ready && Object.keys(command).length === 2) {
      const text = command.message;
      if (typeof text !== "string" || !text.trim() || /^\s*[!/]/u.test(text) || text.includes("\0") ||
          Buffer.byteLength(text) > 65_536) return false;
      this.#prompted = true;
      // Even --no-tools expands @absolute-path into a file attachment before
      // inference. Encode *all* prompt data, including nested source snapshots.
      const message = JSON.stringify({ input: text }).replaceAll("@", "\\u0040");
      return this.#request("prompt", { message });
    }
    if (command.type === "host_tool_result" && typeof command.id === "string" && this.#pending.delete(command.id)) {
      return this.write(command) || this.#reject("tool response write failed");
    }
    return false;
  }

  receive(frame: RpcFrame): boolean {
    if (frame.type === "ready") {
      return (!this.#started && Array.isArray(frame.supportedProtocolVersions) &&
        frame.supportedProtocolVersions.includes(2)) || this.#reject("unexpected ready or no protocol 2");
    }
    if (frame.type === "response") {
      if (!this.#expected || frame.id !== this.#expected.id || frame.command !== this.#expected.command ||
          frame.success !== true) return this.#reject("unconfirmed RPC command");
      clearTimeout(this.#timer);
      this.#expected = null;
      if (frame.command === "prompt") return true;
      const data = frame.data;
      if (!isObject(data)) return this.#reject("missing registration data");
      if (frame.command === "negotiate_protocol") {
        if (data.protocolVersion !== 2) return this.#reject("protocol mismatch");
        return this.#request("set_host_tools", { tools: agentTools(this.launch.worker) });
      }
      if (frame.command === "set_host_tools") {
        if (!isDeepStrictEqual(data.toolNames, agentTools(this.launch.worker).map((tool) => tool.name))) {
          return this.#reject("host tool mismatch");
        }
        return this.#request("get_state", {});
      }
      const model = data.model;
      if (this.launch.transport === "broker") {
        const binding = this.launch.binding;
        if (!binding || !isObject(model) || model.id !== binding.model || model.provider !== "isolated" ||
            model.api !== "openai-completions" || model.baseUrl !== binding.baseUrl || model.maxTokens !== binding.maxTokens) {
          return this.#reject("unexpected model binding");
        }
      } else if (!isObject(model) || model.provider !== this.launch.expectedModel.provider ||
          model.id !== this.launch.expectedModel.id) {
        return this.#reject("unexpected model binding");
      }
      if (!isDeepStrictEqual(data.dumpTools, agentTools(this.launch.worker))) return this.#reject("unexpected effective tools");
      if (typeof data.sessionFile !== "string" || dirname(data.sessionFile) !== this.launch.lineageDir ||
          data.messageCount !== 0 || data.queuedMessageCount !== 0 || data.hasPendingAsyncWork !== false) {
        return this.#reject("unexpected native lineage");
      }
      this.#verified = true;
      return true;
    }
    if (frame.type === "host_tool_call") {
      const call = parseHostToolCall(frame);
      if (!this.#verified || !this.#prompted || this.#expected || !call || !parseAgentTool(call.toolName, call.args, this.launch.worker) ||
          this.#pending.has(call.id) || ++this.#calls > 8) return this.#reject("unexpected host operation");
      this.#pending.add(call.id);
    }
    const cancelled = parseHostToolCancel(frame);
    if (cancelled) this.#pending.delete(cancelled);
    if (frame.type === "host_uri_request" || frame.type === "extension_ui_request" || frame.type === "config_update" ||
        frame.type === "omp_ui_error" || frame.type === "set_host_tools" ||
        (typeof frame.type === "string" && /(?:tools|model).*(?:update|change|refresh)/.test(frame.type))) {
      return this.#reject("runtime capabilities changed");
    }
    if (frame.type === "message_end" && isObject(frame.message) && frame.message.role === "assistant" &&
        (frame.message.provider !== this.launch.expectedModel.provider || frame.message.model !== this.launch.expectedModel.id)) {
      return this.#reject("assistant identity changed");
    }
    return true;
  }
}

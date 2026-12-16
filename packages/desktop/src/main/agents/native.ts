import { randomUUID } from "node:crypto";
import { RpcClient, hostToolTextResult, isObject, parseHostToolCall, type RpcFrame } from "@omp-ui/core";
import { parseAgentTool, type ToolIntent, type WorkerIntent } from "@omp-ui/core/agents/tools";
import type { AgentLaunch } from "@omp-ui/core/agents/launch";
import { BudgetDenied, MAX_INPUT_TOKENS, type BrokerBudget, type Reservation, type Usage } from "./budget";

export interface NativeOmpBudget {
  budget: BrokerBudget;
  grant: { model: string; accountId: string; maxTokens: number; maxCalls: number; worker?: boolean };
  authorize: () => boolean;
  onUsage?: (usage: Usage | null) => void;
}

export interface NativeTurn {
  ompPath: string;
  launch: AgentLaunch;
  signal: AbortSignal;
  input: string;
  invoke(intent: ToolIntent | WorkerIntent): Promise<string>;
  onFrame?(frame: RpcFrame, pid: number | undefined): void;
  ompBudget?: NativeOmpBudget;
}

function extractMessageUsage(callId: string, raw: unknown): Usage | null {
  if (!isObject(raw)) return null;
  const inputBase = typeof raw.input === "number" && Number.isFinite(raw.input) && raw.input >= 0 ? raw.input : null;
  const outputBase = typeof raw.output === "number" && Number.isFinite(raw.output) && raw.output >= 0 ? raw.output : null;
  if (inputBase === null || outputBase === null) return null;
  const cacheRead = typeof raw.cacheRead === "number" && Number.isFinite(raw.cacheRead) && raw.cacheRead >= 0 ? raw.cacheRead : 0;
  const cacheWrite = typeof raw.cacheWrite === "number" && Number.isFinite(raw.cacheWrite) && raw.cacheWrite >= 0 ? raw.cacheWrite : 0;
  const reasoning = typeof raw.reasoningTokens === "number" && Number.isFinite(raw.reasoningTokens) && raw.reasoningTokens >= 0 ? raw.reasoningTokens : 0;
  const input = Math.trunc(inputBase + cacheRead + cacheWrite);
  const output = Math.trunc(outputBase + reasoning);
  if (!Number.isSafeInteger(input) || !Number.isSafeInteger(output) || (input === 0 && output === 0)) return null;
  return { callId, input, output };
}

/** Never release a lease or retire a broker while its child can still run. */
export async function nativeTurn(turn: NativeTurn): Promise<string> {
  const { launch, signal } = turn;
  signal.throwIfAborted();
  const result = Promise.withResolvers<string>();
  const exited = Promise.withResolvers<void>();
  const client = new RpcClient({
    ompPath: turn.ompPath,
    isolatedAgent: launch,
    cwd: launch.cwd,
    lineageDir: launch.lineageDir,
    onFrame,
    onExit() {
      exited.resolve();
      result.reject(new Error("Agent exited before completing the turn"));
    },
    onError(message) {
      result.reject(new Error(message.startsWith("Agent isolation:") ? message : "Agent process failed"));
    },
  });
  const ompBudget = launch.transport === "omp" ? turn.ompBudget : undefined;
  let activeReservation: { callId: string; reservation: Reservation } | null = null;
  let callCount = 0;
  let denial: BudgetDenied | null = null;
  let pending = 0;
  let promptSent = false;
  let accepted = false;
  let finished = false;

  function reserveOmpCall(): void {
    if (!ompBudget) return;
    if (!ompBudget.authorize()) throw new Error("Agent scope changed");
    if (callCount >= ompBudget.grant.maxCalls) {
      throw new BudgetDenied("Root inference allowance unavailable");
    }
    const callId = randomUUID();
    try {
      const reservation = ompBudget.budget.reserve(ompBudget.grant, callId, ompBudget.grant.maxTokens);
      activeReservation = { callId, reservation };
      callCount++;
    } catch (error) {
      if (error instanceof BudgetDenied) denial = error;
      throw error;
    }
  }

  function settleOmpCall(rawUsage: unknown): void {
    if (!ompBudget || !activeReservation) return;
    const { callId, reservation } = activeReservation;
    activeReservation = null;
    const usage = extractMessageUsage(callId, rawUsage);
    if (usage && usage.input <= MAX_INPUT_TOKENS && usage.output <= ompBudget.grant.maxTokens &&
        reservation.settle(usage)) {
      ompBudget.onUsage?.(usage);
    } else {
      reservation.unknown();
      ompBudget.onUsage?.(null);
    }
  }

  function failTurn(error: unknown): void {
    if (finished) return;
    finished = true;
    result.reject(denial ?? error);
  }

  function onFrame(frame: RpcFrame): void {
    if (finished || signal.aborted) return;
    try {
      turn.onFrame?.(frame, client.agentPid);
      if (client.agentReady && !promptSent) {
        promptSent = true;
        reserveOmpCall();
        if (!client.send({ type: "prompt", message: turn.input })) {
          throw new Error("Agent rejected input");
        }
      }
      if (frame.type === "response" && frame.command === "prompt") accepted = true;
      if (frame.type === "message_end" && isObject(frame.message) && frame.message.role === "assistant") {
        settleOmpCall(frame.message.usage);
      }
      const call = parseHostToolCall(frame);
      if (call) {
        const intent = parseAgentTool(call.toolName, call.args, launch.worker);
        if (!intent || !accepted || pending) throw new Error("Unexpected agent request");
        pending++;
        void turn.invoke(intent).then((text) => {
          pending--;
          if (finished || signal.aborted) return;
          if ((launch.worker && !launch.worker.current()) || Buffer.byteLength(text) > 32_768) {
            throw new Error("Agent result rejected");
          }
          reserveOmpCall();
          if (!client.send(hostToolTextResult(call.id, text))) {
            throw new Error("Agent result rejected");
          }
        }).catch(failTurn);
      }
      if (frame.type === "host_tool_cancel") throw new Error("Agent request cancelled");
      if (frame.type === "agent_end") {
        const last = Array.isArray(frame.messages) ? frame.messages.at(-1) : null;
        if (!accepted || pending || frame.isTerminal !== true || last?.role !== "assistant" ||
            last.stopReason !== "stop" || last.provider !== launch.expectedModel.provider ||
            last.model !== launch.expectedModel.id || !Array.isArray(last.content)) {
          throw new Error("Incomplete agent turn");
        }
        const text = last.content.filter((part: { type: string }) => part.type === "text")
          .map((part: { text: string }) => part.text).join("");
        if (!text || Buffer.byteLength(text) > 65_536) throw new Error("Invalid agent reply");
        finished = true;
        result.resolve(text);
      }
    } catch (error) {
      failTurn(error);
    }
  }
  const abort = () => failTurn(new Error("Agent turn cancelled"));
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => failTurn(new Error("Agent turn timed out")), 90_000);
  try {
    return await result.promise;
  } catch (error) {
    throw denial ?? error;
  } finally {
    finished = true;
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    client.kill("SIGKILL");
    await exited.promise;
    const pendingReservation = activeReservation as { callId: string; reservation: Reservation } | null;
    if (pendingReservation !== null) {
      activeReservation = null;
      try {
        pendingReservation.reservation.unknown();
      } catch {
        // Store may already be closed during shutdown.
      }
      ompBudget?.onUsage?.(null);
    }
  }
}

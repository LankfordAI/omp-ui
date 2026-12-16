import { RpcClient, hostToolTextResult, parseHostToolCall, type RpcFrame } from "@omp-ui/core";
import { parseAgentTool, type ToolIntent, type WorkerIntent } from "@omp-ui/core/agents/tools";
import type { AgentLaunch } from "@omp-ui/core/agents/launch";

export interface NativeTurn {
  ompPath: string;
  launch: AgentLaunch;
  signal: AbortSignal;
  input: string;
  invoke(intent: ToolIntent | WorkerIntent): Promise<string>;
  onFrame?(frame: RpcFrame, pid: number | undefined): void;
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
  let pending = 0;
  let accepted = false;
  let finished = false;
  function onFrame(frame: RpcFrame): void {
    if (finished || signal.aborted) return;
    try {
      turn.onFrame?.(frame, client.agentPid);
      if (client.agentReady && !client.send({ type: "prompt", message: turn.input })) {
        throw new Error("Agent rejected input");
      }
      if (frame.type === "response" && frame.command === "prompt") accepted = true;
      const call = parseHostToolCall(frame);
      if (call) {
        const intent = parseAgentTool(call.toolName, call.args, launch.worker);
        if (!intent || !accepted || pending) throw new Error("Unexpected agent request");
        pending++;
        void turn.invoke(intent).then((text) => {
          pending--;
          if (finished || signal.aborted) return;
          if ((launch.worker && !launch.worker.current()) || Buffer.byteLength(text) > 32_768 ||
              !client.send(hostToolTextResult(call.id, text))) {
            throw new Error("Agent result rejected");
          }
        }).catch(result.reject);
      }
      if (frame.type === "host_tool_cancel") throw new Error("Agent request cancelled");
      if (frame.type === "agent_end") {
        const last = Array.isArray(frame.messages) ? frame.messages.at(-1) : null;
        if (!accepted || pending || frame.isTerminal !== true || last?.role !== "assistant" ||
            last.stopReason !== "stop" || last.provider !== "isolated" || last.model !== launch.binding.model ||
            !Array.isArray(last.content)) throw new Error("Incomplete agent turn");
        const text = last.content.filter((part: { type: string }) => part.type === "text")
          .map((part: { text: string }) => part.text).join("");
        if (!text || Buffer.byteLength(text) > 65_536) throw new Error("Invalid agent reply");
        result.resolve(text);
      }
    } catch (error) {
      finished = true;
      result.reject(error);
    }
  }
  const abort = () => result.reject(new Error("Agent turn cancelled"));
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => result.reject(new Error("Agent turn timed out")), 90_000);
  try {
    return await result.promise;
  } finally {
    finished = true;
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    client.kill("SIGKILL");
    await exited.promise;
  }
}

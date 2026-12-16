import type { RpcHostToolDefinition } from "../host-bridge";

// These are requests to the host, not grants. No path, actor, account, approval
// or policy parameters. IDs refer only to resources in the active scope.
const operations = {
  lookup: ["Read a granted source by grant ID", "grantId"],
  draft: ["Save a private draft", "text"],
  remember: ["Request a private correction from this interaction", "text"],
  proposeSkill: ["Propose a private plain-text procedure", "text"],
  suggest: ["Suggest work for review", "text"],
  commitItem: ["Record a commitment from an explicit assignment", "quote"],
  schedule: ["Request a schedule for an accepted responsibility", "itemId", "schedule"],
  openTopic: ["Request a scoped investigation", "text"],
  askPeer: ["Ask a directly granted peer a question", "grantId", "text"],
  startWorker: ["Request work on an authorized checkout", "grantId", "text"],
  report: ["Report an outcome to the originating audience", "text"],
} as const;

export function agentTools(): RpcHostToolDefinition[] {
  return Object.entries(operations).map(([name, [description, ...fields]]) => ({
    name: `agent_${name}`,
    description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
      required: fields,
      additionalProperties: false,
    },
  })).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export type AgentOperation = keyof typeof operations;
export type ToolIntent = {
  [K in AgentOperation]: { kind: K } & Record<Exclude<(typeof operations)[K][number], (typeof operations)[K][0]>, string>
}[AgentOperation];

export function parseAgentTool(name: string, args: unknown): ToolIntent | null {
  const kind = name.slice(6) as AgentOperation;
  if (!name.startsWith("agent_") || !Object.hasOwn(operations, kind) || !args ||
      typeof args !== "object" || Array.isArray(args)) return null;
  const [, ...fields] = operations[kind];
  if (Object.keys(args).length !== fields.length) return null;
  for (const field of fields) {
    const value = (args as Record<string, unknown>)[field];
    if (!Object.hasOwn(args, field) || typeof value !== "string" || !value.trim() ||
        Buffer.byteLength(value) > 32_768 || value.includes("\0")) return null;
  }
  return { kind, ...args } as ToolIntent;
}

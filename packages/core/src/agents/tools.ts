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
  schedule: ["Set a five-field cron schedule for an accepted, unlocked responsibility in its existing time zone", "itemId", "schedule"],
  openTopic: ["Request a scoped investigation", "text"],
  askPeer: ["Ask a directly granted peer a question", "grantId", "text"],
  startWorker: ["Request work on an authorized checkout", "grantId", "text"],
  report: ["Report an outcome to the originating audience", "text"],
} as const;

/** Only opaque IDs cross the wire. A lease is host state, not a model argument. */
export interface WorkerAuthority {
  readonly sources: readonly string[];
  readonly files: Readonly<Record<string, string | null>>;
  readonly tests: readonly string[];
  current(): boolean;
}
export type WorkerIntent =
  | { kind: "lookup"; grantId: string }
  | { kind: "report"; text: string }
  | { kind: "editTrackedText"; fileGrantId: string; expectedHash: string | null; text: string }
  | { kind: "runApprovedTest"; testId: string };

export function agentTools(worker?: WorkerAuthority): RpcHostToolDefinition[] {
  const entries = worker ? { lookup: operations.lookup, report: operations.report } : operations;
  const tools: RpcHostToolDefinition[] = Object.entries(entries).map(([name, [description, ...fields]]) => ({
    name: `agent_${name}`,
    description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
      required: fields,
      additionalProperties: false,
    },
  }));
  if (worker && Object.keys(worker.files).length) tools.push({
    name: "agent_editTrackedText", description: "Replace granted text at its expected SHA-256; null requires absence",
    parameters: { type: "object", additionalProperties: false, required: ["fileGrantId", "expectedHash", "text"],
      properties: { fileGrantId: { type: "string" }, expectedHash: { type: ["string", "null"] }, text: { type: "string" } } },
  });
  if (worker?.tests.length) tools.push({
    name: "agent_runApprovedTest", description: "Run a granted sandbox test by ID",
    parameters: { type: "object", additionalProperties: false, required: ["testId"], properties: { testId: { type: "string" } } },
  });
  return tools.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export type AgentOperation = keyof typeof operations;
export type ToolIntent = {
  [K in AgentOperation]: { kind: K } & Record<Exclude<(typeof operations)[K][number], (typeof operations)[K][0]>, string>
}[AgentOperation];

export function parseAgentTool(name: string, args: unknown, worker?: WorkerAuthority): ToolIntent | WorkerIntent | null {
  if (worker) {
    if (!worker.current() || !args || typeof args !== "object" || Array.isArray(args)) return null;
    const { grantId, testId, fileGrantId, expectedHash, text } = args as Record<string, unknown>;
    const keys = Object.keys(args);
    if (name === "agent_editTrackedText") {
      if (keys.length !== 3 || !keys.every((k) => ["fileGrantId", "expectedHash", "text"].includes(k)) ||
          typeof fileGrantId !== "string" || !Object.hasOwn(worker.files, fileGrantId) ||
          (expectedHash !== null && (typeof expectedHash !== "string" || !/^[0-9a-f]{64}$/.test(expectedHash))) ||
          worker.files[fileGrantId] !== expectedHash || typeof text !== "string" || text.includes("\0") ||
          Buffer.byteLength(text) > 32_768) return null;
      return { kind: "editTrackedText", fileGrantId, expectedHash, text };
    }
    if (name === "agent_runApprovedTest") {
      if (keys.length !== 1 || keys[0] !== "testId" || typeof testId !== "string" || !worker.tests.includes(testId)) return null;
      return { kind: "runApprovedTest", testId };
    }
    if (name !== "agent_report" && !(name === "agent_lookup" && typeof grantId === "string" && worker.sources.includes(grantId))) return null;
  }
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

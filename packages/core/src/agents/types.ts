import type { PromptSchedule } from "../scheduled-prompt";
import type { ImportPreview } from "./import";

export type AgentRef = { hostId: string; agentId: string };
export type AgentMode = "observe" | "act";
export type AgentState = "active" | "paused" | "archived";
export type Actor = { kind: "operator" | "agent" | "peer" | "channel" | "worker" | "system"; id: string };
export interface AgentFeatures {
  isolation: "checking" | "verified" | "blocked";
  reason: string | null;
  override: boolean | null;
  hostId: string;
  pendingStops: number;
}
export interface AgentSettings {
  name: string; avatar: string; purpose: string; instructions: string; modelId: string | null;
  mode: AgentMode; learning: boolean; discovery: boolean; vacation: boolean; timeZone: string;
  frequencyMinutes: number; startHour: number; endHour: number; dailyMicroUsd: number; dailyCalls: number;
  dailyTokens: number; timeoutSeconds: number;
}
export interface AgentSummary extends AgentSettings, AgentRef {
  state: AgentState; revision: number; epoch: number; homeId: string; updatedAt: number;
}
export type SourceKind = "project" | "vault" | "projectMemory" | "globalMemory" | "mcp" | "event" | "peer" | "worker" | "channel";
export interface GrantInput {
  source: SourceKind; resourceId: string; verb: "read" | "write" | "test" | "ask" | "report" | "delegate" | "status";
  fields: string[]; effect: "allow" | "prompt" | "deny"; expiresAt: number | null;
  peer?: AgentRef; recipientId?: string;
}
export interface AgentGrant extends GrantInput {
  id: string; agentId: string; actor: Actor; revision: number; revokedAt: number | null;
}
export interface AgentResource { id: string; label: string; source: SourceKind; fields: string[]; peer?: AgentRef; verb?: GrantInput["verb"] }
export interface WorkerDetail { id: string; agentId: string; itemId: string | null; status: string; worktree: string; diff: string; transcript: string[] }
export interface AgentModel { id: string; model: string; account: string; inputMicroUsdPerMillion: number | null; outputMicroUsdPerMillion: number | null; maxTokens: number }
export interface AgentThread { id: string; agentId: string; kind: "home" | "topic" | "worker" | "background"; title: string; audience: string; origin: string | null; epoch: number }
export interface AgentMessage { id: string; threadId: string; seq: number; role: "operator" | "agent" | "system" | "external"; text: string; at: number; epoch: number; sources: string[]; originSessionId: string | null }
export type KnowledgeKind = "fact" | "draft" | "skill" | "instruction";
export interface Knowledge { id: string; agentId: string; kind: KnowledgeKind; title: string; text: string; revision: number; enabled: boolean; updatedAt: number }
export interface AgentCondition { grantId: string; op: "contains" | "missing" | "changed"; value: string }
export interface ItemInput { summary: string; quote: string; dueAt: number | null; condition: AgentCondition | null; urgent: boolean }
export interface AgentItem extends ItemInput {
  id: string; agentId: string; revision: number; kind: "assignment" | "suggestion" | "responsibility";
  state: "suggested" | "active" | "waiting" | "resolved" | "dismissed" | "paused" | "blocked" | "unknown";
  nextCheck: number | null; evidence: string[]; result: string | null; updatedAt: number;
}
export interface AgentScheduleInput { schedule: PromptSchedule; timeZone: string; enabled: boolean; locked: boolean }
export interface AgentSchedule extends AgentScheduleInput { kind: "agent"; id: string; agentId: string; itemId: string; revision: number; nextAt: number | null; routineId: string | null }
export interface AgentDecision { id: string; agentId: string; itemId: string; revision: number; epoch: number; digest: string; effect: string; evidence: string[]; expiresAt: number; verdict: "approve" | "decline" | "expired" | null }
export interface AgentActivity { seq: number; agentId: string; at: number; event: string; itemId: string | null }
export interface AgentBinding { id: string; agentId: string; kind: "telegram" | "event" | "mcp" | "alerts" | "peer"; accountId: string; recipientId: string; enabled: boolean; revision: number }
export type AgentIntent =
  | { kind: "create"; name: string; avatar: string; purpose: string; modelId: string | null; timeZone: string }
  | { kind: "edit"; patch: Partial<AgentSettings> }
  | { kind: "setPrimary"; ref: AgentRef | null }
  | { kind: "grant"; grant: GrantInput }
  | { kind: "revoke"; grantId: string }
  | { kind: "stopWorker"; workerId: string }
  | { kind: "reconnectTelegram"; bindingId: string }
  | { kind: "pause" | "resume" | "archive" | "restore" | "stop" }
  | { kind: "stopAll" }
  | { kind: "send"; text: string; threadId?: string; originSessionId?: string; contextIds?: string[] }
  | { kind: "startTopic"; title: string; text?: string }
  | { kind: "decide"; decisionId: string; verdict: "approve" | "decline"; digest: string }
  | { kind: "manageItem"; action: "assign" | "suggest"; value: ItemInput }
  | { kind: "manageItem"; action: "edit" | "accept" | "dismiss" | "pause" | "resume" | "undo" | "resolve" | "retry"; itemId: string; value?: ItemInput }
  | { kind: "manageSchedule"; action: "upsert" | "run" | "pause" | "stop" | "delete" | "dryRun" | "associate" | "unlink"; itemId: string; value?: AgentScheduleInput; routineId?: string; digest?: string }
  | { kind: "editKnowledge"; id?: string; knowledgeKind: KnowledgeKind; title: string; text: string; enabled: boolean }
  | { kind: "forget"; id: string }
  | { kind: "revert"; id: string; version: number }
  | { kind: "previewImport"; format: "hermes" | "openclaw"; files: Array<{name: string; text: string}> }
  | { kind: "confirmImport"; digest: string; name: string; selected: string[]; replace: string[]; undo?: boolean }
  | { kind: "promote"; sessionId: string; name: string; messageIds: string[]; knowledgeIds: string[]; skillIds?: string[]; suggestions: string[] }
  | { kind: "manageBinding"; action: "connect" | "disconnect" | "rotate" | "revoke"; binding: AgentBinding };
export interface Command { requestId: string; target: AgentRef | null; expectedHostId?: string; expectedRevision: number; intent: AgentIntent }
export interface Receipt { id: string; revision: number; status: "accepted" | "duplicate" | "blocked" | "conflict"; itemId: string | null; reason: string | null }
export interface PromotionEntry { id: string; role: "user" | "assistant"; text: string }
export interface AgentQuery {
  promotionSessionId?: string;
  page: "roster" | "briefing" | "queue" | "agent" | "thread" | "memory" | "activity" | "schedules" | "importPreview";
  ref?: AgentRef; threadId?: string; itemId?: string; cursor?: number; limit?: number;
}
export interface AgentPage {
  promotion?: PromotionEntry[];
  importPreview?: ImportPreview;
  workers?: WorkerDetail[];
  failedBindings?: string[];
  hostId: string; seq: number; next: number | null; primary: AgentRef | null; primaryRevision: number;
  agents: AgentSummary[]; grants: AgentGrant[]; items: AgentItem[]; schedules: AgentSchedule[]; decisions: AgentDecision[];
  threads: AgentThread[]; messages: AgentMessage[]; knowledge: Knowledge[]; versions: Knowledge[]; activity: AgentActivity[];
  bindings: AgentBinding[]; resources: AgentResource[]; models: AgentModel[];
}
export interface Execution {
  id: string; agentId: string; threadId: string; epoch: number; itemId: string | null; rootId: string; parentId: string | null;
  kind: "direct" | "check" | "discovery" | "topic" | "worker"; dueAt: number; actor: Actor; input: string;
  status: "prepared" | "running" | "recorded" | "pending" | "delivered" | "unknown" | "cancelled" | "blocked";
}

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
  workspaceVersion?: 1;
}
export interface AgentSettings {
  name: string; avatar: string; purpose: string; instructions: string; modelId: string | null;
  thinkingLevel?: string | null;
  mode: AgentMode; learning: boolean; discovery: boolean; vacation: boolean; timeZone: string;
  frequencyMinutes: number; startHour: number; endHour: number; dailyMicroUsd: number; dailyCalls: number;
  dailyTokens: number; timeoutSeconds: number;
}
export interface AgentSummary extends AgentSettings, AgentRef {
  state: AgentState; revision: number; epoch: number; homeId: string; updatedAt: number;
}
export type SourceKind = "project" | "vault" | "projectMemory" | "globalMemory" | "workspace" | "mcp" | "event" | "peer" | "worker" | "channel";
export const READABLE_TEXT_SOURCES = ["project", "vault", "projectMemory", "globalMemory", "workspace", "mcp", "event"] as const;
export type ReadableTextSource = (typeof READABLE_TEXT_SOURCES)[number];
export function isReadableTextSource(source: SourceKind): source is ReadableTextSource {
  return (READABLE_TEXT_SOURCES as readonly string[]).includes(source);
}

export type Initiative = "quiet" | "helpful" | "proactive";
export type Mark = "apex" | "compass" | "shield" | "orbit" | "prism" | "stack" | "wave" | "knot" | "leaf" | "beacon" | "arch" | "grid";
export type Accent = "signal" | "copper" | "iris" | "rose" | "cool" | "ink";
export type AgentStyle = "concise" | "balanced" | "detailed";
export type SetupStage = "welcome" | "discover" | "trial" | "complete" | "skipped";
export interface AgentProfile {
  agentId: string;
  mark: Mark;
  accent: Accent;
  imageDigest: string | null;
  style: AgentStyle;
  initiative: Initiative;
  setupStage: SetupStage;
  pinned: boolean;
  quietUntil: number | null;
  revision: number;
}
export type ProfilePatch = Partial<{
  mark: Mark;
  accent: Accent;
  imageDigest: string | null;
  style: AgentStyle;
  initiative: Initiative;
  pinned: boolean;
  quietUntil: number | null;
  setupStage: SetupStage;
}>;
export type WorkspaceLanding = "resume" | "briefing";
export interface AgentWorkspaceSettings {
  landing: WorkspaceLanding;
  revision: number;
}
export interface AgentTemplateRecord {
  id: string;
  version: number;
  digest: string;
  origin: "bundled" | "local" | "community";
  manifest: string;
  createdAt: number;
}
export interface AgentInstall {
  id: string;
  agentId: string;
  templateId: string;
  version: number;
  digest: string;
  ownerLabel: string;
  jobKey?: string;
  inputs: Record<string, string>;
  resourceIds?: string[];
  skillIds?: string[];
  schedule?: AgentScheduleInput | null;
  stage: "draft" | "tried" | "active" | "discarded" | "removed";
  itemId: string | null;
  revision: number;
}
export interface AgentOutput {
  id: string;
  agentId: string;
  executionId: string;
  threadId: string;
  itemId: string | null;
  kind: "text" | "markdown" | "csv";
  title: string;
  body: string;
  sources: string[];
  at: number;
}
export interface AgentConnection {
  id: string;
  kind: string;
  label: string;
  accountRef: string;
  descriptor: string;
  revision: number;
  disabledAt: number | null;
  status?: "available" | "needs-setup" | "connected" | "expired" | "unavailable";
  lastSuccessAt?: number | null;
  lastError?: string | null;
}
export interface AgentHandoff {
  agentId: string;
  itemId: string;
  hostId: string;
  tabId: string;
  sessionId: string | null;
  status: "open" | "running" | "settled" | "closed" | "failed";
}
export type ContextChoice = { kind: "none" | "selected" | "summary" | "visible"; ids?: string[] };
export type Participation = "requested" | "proactive" | "collaborative";
export interface ReviewedContext {
  sessionId: string;
  scope: ContextChoice;
  digest: string;
  knowledgeIds: string[];
  expiresAt: number;
}
export interface AgentParticipant {
  id: string;
  agentId: string;
  sessionId: string;
  tabId: string;
  processKey: string;
  agentEpoch: number;
  scope: ContextChoice;
  contextDigest: string;
  mode: Participation;
  followNew: boolean;
  autoShare: boolean;
  knowledgeIds: string[];
  expiresAt: number;
  turnsLeft: number;
  autoReviewsLeft: number;
  autoSharesLeft: number;
  lastReviewAt: number | null;
  heartbeatAt: number | null;
  revision: number;
  endedAt: number | null;
  reason: string | null;
}
export interface AgentExchange {
  id: string;
  agentId: string;
  sessionId: string;
  participantId: string | null;
  threadId: string;
  executionId: string;
  anchor: string;
  question: string;
  reply: string | null;
  contextDigest: string;
  state: "pending" | "ready" | "shared" | "dismissed" | "cancelled" | "failed" | "unknown";
  at: number;
  revision: number;
  shareState?: "pending" | "delivered" | "unknown" | "failed" | null;
  wakeId?: string | null;
}
export interface ContextPreviewEntry {
  id: string;
  entryId: string;
  role: "user" | "assistant";
  text: string;
  anchor: string;
}
export interface ContextPreview {
  sessionId: string;
  scope: ContextChoice;
  digest: string;
  expiresAt: number;
  entries: ContextPreviewEntry[];
  exclusions: string[];
  totalBytes: number;
  budgetBytes: number;
  truncated: boolean;
  overBudget: boolean;
  knowledge: Array<{ id: string; title: string; text: string }>;
  error?: string;
}
export interface JobReview {
  installId: string;
  digest: string;
  expiresAt: number;
  account: string | null;
  model: AgentModel | null;
  thinkingLevel?: string | null;
  sourceLabels: string[];
  schedule: AgentScheduleInput | null;
  nextAt: number | null;
  limits: {
    dailyMicroUsd: number;
    dailyCalls: number;
    dailyTokens: number;
    reservationMicroUsd: number | null;
    reservationTokens: number;
    priced: boolean;
  };
  blockers: string[];
  grantDiff: Array<{ action: "create" | "reuse"; resourceId: string; label: string; source: SourceKind }>;
  skillDiff: Array<{ id: string; title: string; action: "add" | "conflict" | "unchanged" }>;
}
export type SessionAgentIntent =
  | { kind: "consult"; context: ReviewedContext; question: string }
  | { kind: "invite"; context: ReviewedContext; mode: Participation; followNew: boolean; autoShare: boolean; question?: string }
  | { kind: "participant"; id: string; action: "ask" | "pause" | "remove" | "revise" | "heartbeat";
      question?: string; context?: ReviewedContext; mode?: Participation; followNew?: boolean; autoShare?: boolean }
  | { kind: "exchange"; id: string; action: "share" | "dismiss" | "cancel"; digest: string }
  | { kind: "humanTurn"; sessionId: string; digest: string; nonce: string; disarm?: boolean };
export type StudioIntent =
  | { kind: "profile"; patch: ProfilePatch; pngBase64?: string }
  | { kind: "landing"; value: WorkspaceLanding }
  | { kind: "saveTemplate"; manifest: string; digest: string; origin?: "local" | "community" }
  | { kind: "removeTemplate"; templateId: string; version: number }
  | { kind: "configureConnection"; action: "save" | "test" | "revoke"; id: string; descriptor?: string }
  | { kind: "prepareJob"; installId?: string; templateId: string; version: number; digest: string; jobKey?: string;
      inputs: Record<string, string>; resourceIds: string[]; skillIds: string[]; schedule?: AgentScheduleInput;
      identity?: { name: string; mark: Mark; accent: Accent; modelId: string | null; thinkingLevel?: string | null; timeZone: string } }
  | { kind: "job"; action: "trial" | "activate" | "discard" | "remove"; installId: string; digest: string }
  | { kind: "draftTemplate"; goal: string }
  | { kind: "saveOutput"; messageId: string; title: string; format: "text" | "markdown" | "csv" }
  | { kind: "deleteOutput"; outputId: string }
  | { kind: "suppressSuggestion"; sourceId: string; digest: string; topicHash: string; decision: "dismissed" | "not_interested" | "snoozed" }
  | { kind: "restoreSuggestions" }
  | { kind: "recordHandoff"; itemId: string; hostId: string; tabId: string; sessionId: string | null; status: AgentHandoff["status"] }
  | SessionAgentIntent;
export type StudioQuery =
  | { page: "catalog" | "connections"; cursor?: number; limit?: number }
  | { page: "outputs" | "installs"; ref: AgentRef; cursor?: number; limit?: number }
  | { page: "image"; digest: string }
  | { page: "participants" | "exchanges"; sessionId: string; cursor?: number; limit?: number }
  | { page: "context"; ref: AgentRef; sessionId: string; scope: ContextChoice; knowledgeIds?: string[] }
  | { page: "jobReview"; ref: AgentRef; installId: string };
export interface GrantInput {
  source: SourceKind; resourceId: string; verb: "read" | "write" | "test" | "ask" | "report" | "delegate" | "status";
  fields: string[]; effect: "allow" | "prompt" | "deny"; expiresAt: number | null;
  peer?: AgentRef; recipientId?: string;
}
export interface AgentGrant extends GrantInput {
  id: string; agentId: string; actor: Actor; revision: number; revokedAt: number | null;
}
export interface AgentResource { id: string; label: string; source: SourceKind; fields: string[]; capability?: string; peer?: AgentRef; verb?: GrantInput["verb"] }
export interface WorkerDetail { id: string; agentId: string; itemId: string | null; status: string; worktree: string; diff: string; transcript: string[] }
export interface AgentModel {
  id: string;
  model: string;
  account: string;
  inputMicroUsdPerMillion: number | null;
  outputMicroUsdPerMillion: number | null;
  maxTokens: number;
  name?: string;
  source?: "omp" | "broker";
  contextWindow?: number;
  reasoning?: boolean;
  thinkingEfforts?: string[];
  input?: string[];
}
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
  | { kind: "create"; name: string; avatar: string; purpose: string; modelId: string | null; thinkingLevel?: string | null; timeZone: string }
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
  | { kind: "manageBinding"; action: "connect" | "disconnect" | "rotate" | "revoke"; binding: AgentBinding }
  | StudioIntent;
export interface Command { requestId: string; target: AgentRef | null; expectedHostId?: string; expectedRevision: number; intent: AgentIntent }
export interface Receipt { id: string; revision: number; status: "accepted" | "duplicate" | "blocked" | "conflict"; itemId: string | null; reason: string | null }
export interface PromotionEntry { id: string; role: "user" | "assistant"; text: string }
export type AgentQuery =
  | {
      promotionSessionId?: string;
      page: "roster" | "briefing" | "queue" | "agent" | "thread" | "memory" | "activity" | "schedules" | "importPreview";
      ref?: AgentRef; threadId?: string; itemId?: string; cursor?: number; limit?: number;
    }
  | StudioQuery;
export interface AgentPage {
  promotion?: PromotionEntry[];
  importPreview?: ImportPreview;
  workers?: WorkerDetail[];
  failedBindings?: string[];
  profiles?: AgentProfile[];
  workspace?: AgentWorkspaceSettings;
  templates?: AgentTemplateRecord[];
  installs?: AgentInstall[];
  outputs?: AgentOutput[];
  connections?: AgentConnection[];
  imagePngBase64?: string | null;
  participants?: AgentParticipant[];
  exchanges?: AgentExchange[];
  contextPreview?: ContextPreview;
  jobReview?: JobReview;
  handoffs?: AgentHandoff[];
  hostId: string; seq: number; next: number | null; primary: AgentRef | null; primaryRevision: number;
  agents: AgentSummary[]; grants: AgentGrant[]; items: AgentItem[]; schedules: AgentSchedule[]; decisions: AgentDecision[];
  threads: AgentThread[]; messages: AgentMessage[]; knowledge: Knowledge[]; versions: Knowledge[]; activity: AgentActivity[];
  bindings: AgentBinding[]; resources: AgentResource[]; models: AgentModel[];
  ompModelCount?: number;
}
export interface Execution {
  id: string; agentId: string; threadId: string; epoch: number; itemId: string | null; rootId: string; parentId: string | null;
  kind: "direct" | "check" | "discovery" | "topic" | "worker" | "participation"; dueAt: number; actor: Actor; input: string;
  status: "prepared" | "running" | "recorded" | "pending" | "delivered" | "unknown" | "cancelled" | "blocked";
}

import { isObject } from "./guards";
import { APPROVAL_MODES } from "./approval";
import {
  isReviewHash,
  isReviewId,
  parseGuestDisplayName,
  parseShareLabel,
  parseShareMaxUses,
  type GuestUploadRequest,
  type NativeShareCreateOptions,
} from "./native-share";
import type {
  ManagedShareCloudflaredDisconnectInput,
  ManagedShareCloudflaredLoginInput,
  ManagedShareCloudflaredNamedConfigureInput,
  ManagedShareProviderKind,
  ManagedShareRelayConfigureInput,
  ManagedShareRelayRoutingMode,
  ManagedShareStartInput,
} from "./managed-share";
import type { ReviewEdit, ReviewRange, ReviewSource } from "./native-share-review";
import {
  isDocEpoch,
  isSharedDocHash,
  isSharedDocId,
  SHARED_DOC_CONTEXT_MAX,
  SHARED_DOC_INSERT_MAX,
  SHARED_DOC_NOTE_MAX,
  SHARED_DOC_TEXT_MAX,
  SHARED_DOC_TITLE_MAX,
  type DocAuthor,
  type DocSyncCursor,
  type SharedDocCursor,
  type SharedDocEdit,
  type SharedDocOp,
  type SharedDocSendSelection,
} from "./native-share-docs";
import {
  isSharedArtifactId,
  isSharedArtifactUuid,
  SHARED_ARTIFACT_MAX_PATCH_KEYS,
  validateSharedArtifactPatchOp,
  type SharedArtifactBaseEntry,
  type SharedArtifactOwnerEdit,
  type SharedArtifactPatchOp,
  type SharedArtifactSyncCursor,
} from "./native-share-artifacts";
import {
  isSharedSketchId,
  isSharedSketchTitle,
  SHARED_SKETCH_BASE_MAX_BYTES,
  SHARED_SKETCH_MAX_MARKS,
  SHARED_SKETCH_MAX_POINTS,
  SHARED_SKETCH_MAX_TEXT,
  type SharedSketchEdit,
  type SharedSketchId,
  type SharedSketchLive,
  type SharedSketchLiveMark,
} from "./native-share-sketches";
import {
  fitSketchSize,
  SKETCH_ARROW_HEADS,
  SKETCH_BOX_SHAPES,
  SKETCH_COLORS,
  SKETCH_FILLS,
  SKETCH_MAX_SIDE,
  SKETCH_TEXT_SIZE_MAX,
  SKETCH_TEXT_SIZE_MIN,
  SKETCH_WIDTHS,
  type SketchDoc,
  type SketchItem,
  type SketchOp,
} from "./sketch";
import {
  isSoloSketchId,
  SOLO_SKETCH_MAX_MARKS,
  SOLO_SKETCH_MAX_TEXT,
  type SoloSketchAccessLevel,
  type SoloSketchId,
  type SoloSketchOwnerEdit,
  type SoloSketchOwnerOp,
} from "./solo-sketch";
import { parseAgentCommand, parseAgentQuery } from "./agents/parse";
import {
  SETTLED_RETENTION_MAX_DAYS,
  SETTLED_RETENTION_MIN_DAYS,
  isValidSettledRetentionDays,
} from "./settled-retention-constants";
import {
  parseFleetInteractiveSpawnRequest,
  parseSpawnRequest,
  type FleetInteractiveSpawnRequest,
} from "./spawn-request";
import {
  parseFleetDetachedExecRequest,
  parseFleetDispatchRequest,
  parseFleetExecPollRequest,
  parseFleetSendRequest,
  parseFleetFinishRequest,
  parseFleetSessionRequest,
  parseFleetExecRequest,
  parseFleetProjectFilesRequest,
  parseFleetProjectManageRequest,
  parseFleetProviderKeysRequest,
  parseFleetRequester,
  parseFleetTerminalEndRequest,
  parseFleetTerminalId,
  parseFleetTerminalOpenRequest,
  parseFleetTerminalRenewRequest,
  parseFleetUpdateMemberRequest,
  parseFleetUpdatePollRequest,
  parseFleetUpdateRequest,
  FLEET_RUNGS,
  type FleetDetachedExecRequest,
  type FleetDispatchRequest,
  type FleetExecPollRequest,
  type FleetSendRequest,
  type FleetFinishRequest,
  type FleetSessionRequest,
  type FleetExecRequest,
  type FleetProjectFilesRequest,
  type FleetProjectManageRequest,
  type FleetProviderKeysRequest,
  type FleetUpdateMemberRequest,
  type FleetUpdatePollRequest,
  type FleetUpdateRequest,
  type FleetGrantRaiseRequest,
  type FleetRequester,
  type FleetRung,
  type FleetTerminalEndRequest,
  type FleetTerminalOpenRequest,
  type FleetTerminalRenewRequest,
  type PlacementPreference,
} from "./fleet";
import {
  parseFleetGitBundlePullAbortRequest,
  parseFleetGitBundlePullChunkRequest,
  parseFleetGitBundlePullStartRequest,
  parseFleetGitBundlePushChunkRequest,
  parseFleetGitBundlePushFinishRequest,
  parseFleetGitBundlePushStartRequest,
  parseFleetGitHasCommitRequest,
  type FleetGitBundlePullAbortRequest,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePullStartRequest,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePushStartRequest,
  type FleetGitHasCommitRequest,
  type FleetPullBranchOptions,
} from "./fleet-git-sync";
import {
  parseContinueOnHostRequest,
  parseSessionHandoffFinishRequest,
  parseSessionHandoffGitCleanupRequest,
  parseSessionHandoffGitOpenRequest,
  parseSessionHandoffInfoRequest,
  parseSessionHandoffMarkMovedRequest,
  parseSessionHandoffPreflightRequest,
  parseSessionHandoffPreviewRequest,
  parseSessionHandoffStopRequest,
  type ContinueOnHostRequest,
  type SessionHandoffFinishRequest,
  type SessionHandoffGitCleanupRequest,
  type SessionHandoffGitOpenRequest,
  type SessionHandoffInfoRequest,
  type SessionHandoffMarkMovedRequest,
  type SessionHandoffPreflightRequest,
  type SessionHandoffPreviewRequest,
  type SessionHandoffStopRequest,
} from "./session-handoff";
import type { RpcFrame } from "./rpc/codec";
import type { BrowserPaneInputEvent, BrowserPaneNavigate } from "./browser-pane";
import {
  isShareCapability,
  MAX_SHARE_LAUNCH_CONCURRENT,
  MAX_SHARE_LAUNCH_COST_USD,
  type ShareCapability,
  type ShareGrantsPatch,
  type ShareGroupCreateInput,
  type ShareGroupUpdateInput,
  type SharePersonCreateInput,
  type SharePersonIssueInviteOptions,
  type SharePersonUpdateInput,
  type ShareProjectGrant,
  type ShareProjectLaunchPolicy,
  type ShareRolePreset,
  type ShareSessionGrant,
  type ShareSessionRestriction,
  type ShareSessionRestrictionEntry,
} from "./share-people";
import {
  DEVICE_AVD_PATTERN,
  DEVICE_BINDING_ID_PATTERN,
  DEVICE_BUTTONS,
  DEVICE_SERIAL_PATTERN,
  type DevicePaneAction,
  type DevicePaneInputEvent,
} from "./device-pane";
import { parseDeviceSystemImagePackage } from "./device-profiles";
import type { HeldPromptRequest } from "./held-prompt";
import {
  SWARM_ROLES,
  normalizeSwarmRoleModelSelector,
  type SwarmResumeOptions,
  type SwarmRoleModels,
  type SwarmStartOptions,
  type SwarmWorkerToolReplyPayload,
} from "./swarm";
import { parseScheduledPromptRequest, type ScheduledPromptRequest } from "./scheduled-prompt";
import {
  parseRoutineDryRunRequest,
  parseRoutineInput,
  parseRoutinePatch,
  parseRoutineSpendDefaults,
  parseRoutineTestScriptRequest,
  type RoutineDryRunRequest,
  type RoutineInput,
  type RoutinePatch,
  type RoutineSpendDefaultsInput,
  type RoutineTestScriptRequest,
} from "./routine";
import type {
  CustomizationsBrowseGithubMcpRequest,
  CustomizationsBrowseSkillshareRequest,
  CustomizationsBrowseSkillsShRequest,
  CustomizationsDiscoverPluginsRequest,
  CustomizationsInstallSkillsShRequest,
  CustomizationsManageMarketplaceRequest,
  CustomizationsPluginActionRequest,
  CustomizationsPreviewSkillsShRequest,
  CustomizationsReadSkillsShFileRequest,
  CustomizationsRemoveLocalSkillRequest,
  CustomizationsSkillshareActionRequest,
  CustomizationsSourcePrefs,
  CustomizationScope,
  McpRemoveServerRequest,
  McpUpsertServerRequest,
} from "./customizations-types";
import {
  isHostToolGroup,
  isHostToolPreference,
  type HostToolGroup,
  type HostToolPreference,
} from "./host-tool-preferences";
import type {
  AgentMode,
  ApprovalMode,
  SpendCapKey,
  ServiceTier,
  BranchListOptions,
  ConsoleProgram,
  DiagnosticsExportRequest,
  DocumentAttachment,
  GlassChrome,
  FinishOutcome,
  ImageAttachment,
  KnowledgeHome,
  ProjectIconRequest,
  McpSetEnabledRequest,
  OmpSettingValue,
  PlanFormat,
  ProjectOpenTarget,
  ProjectWorktreeSetup,
  RemoteBind,
  RemoteTlsMode,
  RemoteInstanceInput,
  RemoteInstancePatch,
  SessionCapabilityOverrides,
  SessionMode,
  SpawnRequest,
  ScopedCapabilityMutation,
  SttTranscribeRequest,
  TranscriptWidth,
  TranscriptStyle,
  UpdateTrain,
  VaultNoteVoice,
  WorkspacePolicy,
  WorktreeReleaseOptions,
  WatchdogAdvisorEntry,
  WatchdogDocument,
  WatchdogWriteRequest,
} from "./types";
import {
  PLAN_REVIEW_MAX_EXCHANGES,
  PLAN_REVIEW_MIN_EXCHANGES,
  isValidPlanReviewMaxExchanges,
} from "./plan-review";
import type {
  PlanImplementationSource,
  PlanReviewLoopMode,
  StartLinkedPlanBuildRequest,
  StartLinkedPlanBuildWorktreeMint,
} from "./types";
import type { CouncilDocument, CouncilMember, CouncilWriteRequest } from "./council-config";
import type { LiveHistoryTurn } from "./live-voice";
import { isSubagentModelMap, type SubagentModelMap } from "./subagent-model";
import { parseWebhookInput, parseWebhookPatch, type WebhookInput, type WebhookPatch } from "./webhook";
import { VSCODE_THEME_FILE_BYTES_MAX, type VsCodeThemeFileInput } from "./vscode-theme";
import { isStoredThemeDraft, type StoredThemeDraft } from "./theme-file";
import { isRepositoryThemeInstallRequest, type RepositoryThemeInstallRequest } from "./theme-repository-format";
import { GIT_SHA } from "./theme-origin";
import { keybindingOverridesError, type KeybindingOverrides } from "./keybindings";
import { parseMcpClientInput, parseMcpClientPatch, type McpClientInput, type McpClientPatch } from "./mcp-endpoint";
import { assertArtifactKey, assertArtifactUuid } from "./artifacts";
import type {
  ArtifactAcceptRevisionRequest, ArtifactApplyCaptureRequest, ArtifactDeleteRequest,
  ArtifactRenameRequest, ArtifactPinRequest, ArtifactPruneRequest, ArtifactReadThumbnailRequest, ArtifactRestoreSnapshotRequest, ArtifactSavePartRequest, ArtifactExportHtmlSourceRequest, ArtifactExportOpenUiSourceRequest, ArtifactPatchUserStateRequest, ArtifactPatchDraftStateRequest, ArtifactJsonObject,
  ArtifactDescribeRequest, ArtifactKeepRequest, ArtifactListRequest,
  ArtifactPrepareRefreshRequest, ArtifactReadRequest, ArtifactReferenceRequest,
  ArtifactResolveSourceRequest, ArtifactDraftDataRequest,
} from "./artifacts";

export interface ArgCodec<T> {
  readonly expected: string;
  decode(value: unknown, path: string): T;
}

export type ArgCodecs<Args extends readonly unknown[]> = {
  [K in keyof Args]-?: ArgCodec<Args[K]>;
};

type CodecValue<Codec> = Codec extends ArgCodec<infer Value> ? Value : never;
type FieldCodecs = Readonly<Record<string, ArgCodec<unknown>>>;
type DecodedFields<Fields extends FieldCodecs> = {
  [Key in keyof Fields]: CodecValue<Fields[Key]>;
};

/** Reject objects carrying fields the shape does not name — no silent halves. */
function exactKeys(fields: Record<string, unknown>, keys: readonly string[], path: string): void {
  for (const name of Object.keys(fields)) {
    if (!keys.includes(name)) fail(`${path}.${name}`, `absent (known: ${keys.join(", ")})`);
  }
}
function fail(path: string, expected: string): never {
  throw new Error(`${path} must be ${expected}`);
}

function codec<T>(expected: string, accepts: (value: unknown) => boolean): ArgCodec<T> {
  return {
    expected,
    decode(value, path) {
      if (!accepts(value)) fail(path, expected);
      return value as T;
    },
  };
}

export function str(): ArgCodec<string> {
  return codec("a string", (value) => typeof value === "string");
}

/** A string of at most `max` UTF-16 units; the browser pane's text and URL bounds. */
function shortStr(max: number): ArgCodec<string> {
  return codec(`a string of at most ${max} characters`, (value) => typeof value === "string" && value.length <= max);
}

/** Accepts anything: the remote decodes proxied args with its own codecs. */
export function any(): ArgCodec<unknown> {
  return codec("any value", () => true);
}

export function num(): ArgCodec<number> {
  return codec("a finite number", (value) => typeof value === "number" && Number.isFinite(value));
}

export function bool(): ArgCodec<boolean> {
  return codec("a boolean", (value) => typeof value === "boolean");
}

export function nullable<T>(inner: ArgCodec<T>): ArgCodec<T | null> {
  return {
    expected: `${inner.expected} or null`,
    decode(value, path) {
      return value === null ? null : inner.decode(value, path);
    },
  };
}

export function optional<T>(inner: ArgCodec<T>): ArgCodec<T | undefined> {
  return {
    expected: `${inner.expected} or undefined`,
    decode(value, path) {
      return value === undefined ? undefined : inner.decode(value, path);
    },
  };
}

export function trailingOptional<T>(inner: ArgCodec<T>): ArgCodec<T | undefined> {
  return {
    expected: `${inner.expected}, null, or undefined`,
    decode(value, path) {
      return value === undefined || value === null ? undefined : inner.decode(value, path);
    },
  };
}

export function lit<const T extends string | number | boolean | null>(expectedValue: T): ArgCodec<T> {
  return codec(JSON.stringify(expectedValue), (value) => value === expectedValue);
}

export function oneOf<const Values extends readonly string[]>(
  ...values: Values
): ArgCodec<Values[number]> {
  return codec(values.map((value) => JSON.stringify(value)).join(" or "), (value) =>
    typeof value === "string" && values.includes(value as Values[number]),
  );
}

export function arrayOf<T>(inner: ArgCodec<T>): ArgCodec<T[]> {
  const expected = `an array of ${inner.expected}`;
  return {
    expected,
    decode(value, path) {
      if (!Array.isArray(value)) fail(path, expected);
      for (let index = 0; index < value.length; index += 1) {
        inner.decode(value[index], `${path}[${index}]`);
      }
      return value as T[];
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isObject(value) || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function objectOf<const Fields extends FieldCodecs>(
  fields: Fields,
): ArgCodec<DecodedFields<Fields>>;
export function objectOf<T extends object>(fields: {
  readonly [Key in keyof T]-?: ArgCodec<T[Key]>;
}): ArgCodec<T>;
export function objectOf(fields: FieldCodecs): ArgCodec<Record<string, unknown>> {
  const expected = "an object with the declared fields";
  const declaredKeys = Object.keys(fields);
  return {
    expected,
    decode(value, path) {
      if (!isPlainRecord(value)) fail(path, expected);
      if (Object.keys(value).some((key) => !declaredKeys.includes(key))) {
        fail(path, expected);
      }
      for (const key of declaredKeys) {
        const fieldValue = Object.hasOwn(value, key) ? value[key] : undefined;
        fields[key]!.decode(fieldValue, `${path}.${key}`);
      }
      return value;
    },
  };
}

export function record(): ArgCodec<Record<string, unknown>> {
  return codec("a plain object", isPlainRecord);
}


const artifactUuidCodec: ArgCodec<string> = {
  expected: "an artifact UUID",
  decode(value) { assertArtifactUuid(value); return value; },
};
const artifactKeyCodec: ArgCodec<string> = {
  expected: "an artifact data key",
  decode(value) { assertArtifactKey(value); return value; },
};
const artifactOffsetCodec = codec<number>("a nonnegative byte offset", value => Number.isSafeInteger(value) && (value as number) >= 0);
/** A spill id: digits only, as `local://<id>.log` spells it. */
export const spillIdCodec = codec<number>("a nonnegative integer spill id", value => Number.isSafeInteger(value) && (value as number) >= 0);
const artifactLimitCodec = codec<number>("a page limit from 4 to 65536", value => Number.isSafeInteger(value) && (value as number) >= 4 && (value as number) <= 65536);
const artifactHeadsCodec: ArgCodec<Record<string, string>> = {
  expected: "dataset keys mapped to immutable dataset UUIDs",
  decode(value, path) {
    const fields = record().decode(value, path);
    if (Object.keys(fields).length > 32) fail(path, "at most 32 dataset heads");
    for (const [key, head] of Object.entries(fields)) {
      artifactKeyCodec.decode(key, path);
      artifactUuidCodec.decode(head, `${path}.${key}`);
    }
    return fields as Record<string, string>;
  },
};
export const artifactListCodec = objectOf<ArtifactListRequest>({
  cursor: optional(shortStr(200)),
  limit: optional(codec<number>("an integer from 1 to 50", value => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 50)),
  query: optional(shortStr(200)),
  filter: optional(oneOf("all", "review", "managed", "document")),
  origin: optional(shortStr(512)),
  sort: optional(oneOf("recent", "name", "revisions")),
});
export const artifactDescribeCodec = objectOf<ArtifactDescribeRequest>({
  artifactId: artifactUuidCodec, codeRevisionId: optional(artifactUuidCodec), dataSnapshotId: optional(artifactUuidCodec),
});
export const artifactDraftDataCodec = objectOf<ArtifactDraftDataRequest>({draftId: artifactUuidCodec});
export const artifactReadCodec = objectOf<ArtifactReadRequest>({
  artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec, dataSnapshotId: artifactUuidCodec,
  part: oneOf("definition", "state", "dataset"), datasetId: optional(artifactKeyCodec),
  captureId: optional(artifactUuidCodec),
  offset: optional(artifactOffsetCodec), limit: optional(artifactLimitCodec),
});
export const artifactSourceCodec = objectOf<ArtifactResolveSourceRequest>({
  tabId: shortStr(200), sessionId: nullable(artifactUuidCodec), toolCallId: nullable(shortStr(200)),
  sourceHash: codec<string>("a SHA256 digest", value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)),
  draftId: optional(artifactUuidCodec),
});
export const artifactKeepCodec = objectOf<ArtifactKeepRequest>({draftId: artifactUuidCodec, title: shortStr(200)});
export const artifactAcceptCodec = objectOf<ArtifactAcceptRevisionRequest>({draftId: artifactUuidCodec, expectedCodeRevisionId: artifactUuidCodec});
export const artifactReferenceCodec = objectOf<ArtifactReferenceRequest>({
  targetTabId: shortStr(200), artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec,
  dataSnapshotId: artifactUuidCodec, includeData: bool(),
});
// autoApply/scheduledBy (ADR-0101) are host-minted only; the renderer channel can never set them.
export const artifactRefreshCodec = objectOf<Omit<ArtifactPrepareRefreshRequest, "sessionId" | "includeData" | "autoApply" | "scheduledBy">>({
  targetTabId: shortStr(200), artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec,
  dataSnapshotId: artifactUuidCodec, datasetIds: arrayOf(artifactKeyCodec),
});
export const artifactApplyCodec = objectOf<ArtifactApplyCaptureRequest>({
  captureId: artifactUuidCodec, expectedCodeRevisionId: artifactUuidCodec, expectedDatasetHeads: artifactHeadsCodec,
});
export const artifactDiscardCodec = objectOf<{draftId: string}>({draftId: artifactUuidCodec});
export const artifactDeleteCodec = objectOf<ArtifactDeleteRequest>({artifactId: artifactUuidCodec, expectedGeneration: artifactOffsetCodec});
export const artifactRenameCodec = objectOf<ArtifactRenameRequest>({artifactId: artifactUuidCodec, expectedGeneration: artifactOffsetCodec, title: shortStr(200)});
export const artifactPinCodec = objectOf<ArtifactPinRequest>({artifactId: artifactUuidCodec, expectedGeneration: artifactOffsetCodec, pinned: bool()});
export const artifactReadThumbnailCodec = objectOf<ArtifactReadThumbnailRequest>({artifactId: artifactUuidCodec, dark: bool()});
export const artifactDiscardCaptureCodec = objectOf<{captureId: string}>({captureId: artifactUuidCodec});
export const artifactDismissRefreshCodec = objectOf<{refreshRequestId: string}>({refreshRequestId: artifactUuidCodec});
export const artifactPruneCodec = objectOf<ArtifactPruneRequest>({artifactId: artifactUuidCodec, expectedGeneration: artifactOffsetCodec, keepRevisions: artifactOffsetCodec, keepSnapshots: artifactOffsetCodec});
export const artifactRestoreCodec = objectOf<ArtifactRestoreSnapshotRequest>({artifactId: artifactUuidCodec, dataSnapshotId: artifactUuidCodec, expectedCodeRevisionId: artifactUuidCodec});
export const artifactSavePartCodec = objectOf<ArtifactSavePartRequest>({
  artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec, dataSnapshotId: artifactUuidCodec,
  part: oneOf("dataset"), datasetId: artifactKeyCodec, captureId: optional(artifactUuidCodec),
});
const artifactThemeCodec: ArgCodec<{ dark: boolean; tokens: Record<string, string> }> = {
  expected: "an artifact theme",
  decode(value, path) {
    const fields = record().decode(value, path);
    if (Object.keys(fields).length !== 2 || typeof fields.dark !== "boolean") fail(path, "exactly dark plus tokens");
    const tokens = record().decode(fields.tokens, `${path}.tokens`) as Record<string, string>;
    if (Object.keys(tokens).length > 128) fail(`${path}.tokens`, "at most 128 tokens");
    for (const [name, token] of Object.entries(tokens)) {
      if (!/^--[a-z][a-z0-9-]{0,63}$/.test(name) || typeof token !== "string" || token.length > 128 || !/^[#(),.%\s\dA-Za-z+/-]+$/.test(token) || /\burl\s*\(/i.test(token)) fail(`${path}.tokens.${name}`, "a safe CSS token value");
    }
    return { dark: fields.dark, tokens };
  },
};
export const artifactExportHtmlCodec = objectOf<ArtifactExportHtmlSourceRequest>({artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec, theme: artifactThemeCodec});
export const artifactExportOpenUiCodec = objectOf<ArtifactExportOpenUiSourceRequest>({artifactId: artifactUuidCodec, codeRevisionId: artifactUuidCodec});
const artifactJsonObjectCodec: ArgCodec<ArtifactJsonObject> = {
  expected: "a JSON object",
  decode(value, path) {
    const fields = record().decode(value, path);
    return fields as ArtifactJsonObject;
  },
};
export const artifactPatchUserStateCodec = objectOf<ArtifactPatchUserStateRequest>({
  artifactId: artifactUuidCodec,
  expectedCodeRevisionId: artifactUuidCodec,
  expectedDataSnapshotId: artifactUuidCodec,
  expectedStateRevision: artifactOffsetCodec,
  set: artifactJsonObjectCodec,
  remove: optional(arrayOf(artifactKeyCodec)),
});
export const artifactPatchDraftStateCodec = objectOf<ArtifactPatchDraftStateRequest>({
  draftId: artifactUuidCodec,
  expectedStateRevision: artifactOffsetCodec,
  set: artifactJsonObjectCodec,
  remove: optional(arrayOf(artifactKeyCodec)),
});
export const sessionModeCodec: ArgCodec<SessionMode> = oneOf("pty", "rpc-ui");
export const agentModeCodec: ArgCodec<AgentMode> = oneOf("plan", "build");
export const workspacePolicyCodec: ArgCodec<WorkspacePolicy> = oneOf("auto", "worktree", "checkout");
export const finishOutcomeCodec: ArgCodec<FinishOutcome> = oneOf("merge", "keep");
export const projectWorktreeSetupCodec: ArgCodec<ProjectWorktreeSetup> = objectOf<ProjectWorktreeSetup>({
  copyPaths: arrayOf(str()),
  copyMode: oneOf("copy", "symlink"),
  postCreateCommand: nullable(str()),
});
export const planFormatCodec: ArgCodec<PlanFormat> = oneOf("html", "md");
export const approvalModeCodec: ArgCodec<ApprovalMode> = oneOf(...APPROVAL_MODES);
export const spendCapKeyCodec: ArgCodec<SpendCapKey> = oneOf("warnCost", "maxCost");
export const serviceTierCodec: ArgCodec<ServiceTier> = oneOf("priority", "ultrafast");
export const transcriptWidthCodec: ArgCodec<TranscriptWidth> = oneOf("comfortable", "wide", "full");
export const transcriptStyleCodec: ArgCodec<TranscriptStyle> = oneOf("detailed", "clean");
export const glassChromeCodec: ArgCodec<GlassChrome> = oneOf("off", "subtle", "frosted");
/** The whole override map (issue #998): every chord valid for its action, no two actions sharing one. */
export const keybindingOverridesCodec: ArgCodec<KeybindingOverrides> = {
  expected: "a keybinding override map",
  decode(value, path) {
    const fields = record().decode(value, path);
    for (const [id, chord] of Object.entries(fields)) {
      if (typeof chord !== "string") fail(`${path}.${id}`, "a chord string");
    }
    const problem = keybindingOverridesError(fields as Record<string, string>);
    if (problem !== null) fail(path, `a keybinding override map (${problem})`);
    return fields as KeybindingOverrides;
  },
};
/** One picked VS Code theme file (issue #999): its base name and bounded UTF-8 text. */
export const vsCodeThemeFileCodec: ArgCodec<VsCodeThemeFileInput> = objectOf<VsCodeThemeFileInput>({
  name: shortStr(255),
  text: shortStr(VSCODE_THEME_FILE_BYTES_MAX),
});
/** One authoring route's save request (issue #1168); isStoredThemeDraft bounds the backdrop payload. */
export const storedThemeDraftCodec: ArgCodec<StoredThemeDraft> = codec<StoredThemeDraft>(
  "a stored theme draft",
  isStoredThemeDraft,
);
/** A backdrop asset's lowercase hex SHA-256 (issue #1168). */
export const backdropHashCodec: ArgCodec<string> = codec<string>(
  "a backdrop asset hash",
  (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value),
);
/** A theme repository as typed (#1178): owner/repo or a github.com address; the host canonicalizes it. */
export const themeRepositoryInputCodec: ArgCodec<string> = shortStr(200);
/** One repository theme install (#1178): canonical owner/repo, a 40-hex commit, a validated path. */
export const repositoryThemeInstallCodec = codec<RepositoryThemeInstallRequest>(
  "a repository theme install request",
  isRepositoryThemeInstallRequest,
);
export const projectOpenTargetCodec: ArgCodec<ProjectOpenTarget> = oneOf(
  "vscode",
  "files",
  "terminal",
);
/**
 * The console-drawer program. `shell`/`omp-tui` ride as plain literals;
 * `omp-login` is structured (issue #1197): the spawn is per-provider, so it
 * carries the provider id — a slug-ish token with no whitespace or control
 * characters. Main validates the id against its own terminal-login roster; the
 * codec only rejects shapes that could never be one.
 */
export const consoleProgramCodec: ArgCodec<ConsoleProgram> = {
  expected: `"shell" or "omp-tui" or { program: "omp-login", providerId }`,
  decode(value, path) {
    if (value === "shell" || value === "omp-tui") return value;
    if (!isPlainRecord(value) || Object.keys(value).some((key) => key !== "program" && key !== "providerId")) {
      fail(path, "a console program");
    }
    lit("omp-login").decode(value["program"], `${path}.program`);
    const providerId = codec<string>(
      "a provider id of at most 128 characters with no whitespace or control characters",
      (id) =>
        typeof id === "string"
        && id.length > 0
        && id.length <= 128
        && ![...id].some((ch) => /\s/.test(ch) || (ch.codePointAt(0) ?? 0) < 0x20),
    ).decode(value["providerId"], `${path}.providerId`);
    return { program: "omp-login", providerId };
  },
};
export const remoteBindCodec: ArgCodec<RemoteBind> = oneOf("localhost", "lan");
export const remoteTlsModeCodec: ArgCodec<RemoteTlsMode> = oneOf("off", "self-signed", "custom");
/** The omp collab access levels (issue #686). */
export const collabAccessCodec: ArgCodec<"full" | "view"> = oneOf("full", "view");
export const updateTrainCodec: ArgCodec<UpdateTrain> = oneOf("stable", "nightly");

export const vaultNoteVoiceCodec: ArgCodec<VaultNoteVoice> = oneOf("user", "assistant");

/** One persisted live transcript turn (#817): strict record — the writer
 * dispatches exactly role/turn/text, and main re-validates on disk anyway. */
export const liveHistoryTurnCodec: ArgCodec<LiveHistoryTurn> = {
  expected: "a { role: user | assistant, turn, text } live transcript turn",
  decode(value, path) {
    return objectOf<LiveHistoryTurn>({
      role: oneOf("user", "assistant"),
      turn: codec("a non-negative safe integer", (v) => Number.isSafeInteger(v) && (v as number) >= 0),
      text: str(),
    }).decode(value, path);
  },
};

export const remoteInstanceSecretCodec: ArgCodec<RemoteInstanceInput["secret"]> = {
  expected: "a { kind: password | token | pair, value } secret",
  decode(value, path) {
    return objectOf({ kind: oneOf("password", "token", "pair"), value: str() }).decode(value, path) as
      RemoteInstanceInput["secret"];
  },
};
export const remoteInstanceInputCodec: ArgCodec<RemoteInstanceInput> = objectOf<RemoteInstanceInput>({
  url: str(),
  nickname: str(),
  secret: remoteInstanceSecretCodec,
  mutualJoin: optional(bool()),
  tlsFingerprint: optional(nullable(str())),
});
export const remoteInstancePatchCodec: ArgCodec<RemoteInstancePatch> = objectOf<RemoteInstancePatch>({
  nickname: optional(str()),
  url: optional(str()),
  secret: optional(remoteInstanceSecretCodec),
  tlsFingerprint: optional(nullable(str())),
});

export const imageAttachmentCodec: ArgCodec<ImageAttachment> = objectOf<ImageAttachment>({
  type: lit("image"),
  data: str(),
  mimeType: str(),
});

/** Exactly one of data/path must be present; main's resolver enforces it too. */
export const documentAttachmentCodec: ArgCodec<DocumentAttachment> = {
  expected: "a { type: document, name, mimeType, data | path } attachment",
  decode(value, path) {
    const doc = objectOf<DocumentAttachment>({
      type: lit("document"),
      name: str(),
      mimeType: str(),
      data: optional(str()),
      path: optional(str()),
    }).decode(value, path);
    if ((doc.data === undefined) === (doc.path === undefined)) {
      fail(path, "exactly one of data/path");
    }
    return doc;
  },
};

export const mcpSetEnabledRequestCodec: ArgCodec<McpSetEnabledRequest> =
  objectOf<McpSetEnabledRequest>({
    projectCwd: nullable(str()),
    name: str(),
    sourcePath: optional(str()),
    enabled: bool(),
  });

/** One string-keyed boolean map (a capability override member, issue #1431). */
function booleanMapCodec(label: string): ArgCodec<Record<string, boolean>> {
  return codec<Record<string, boolean>>(label, (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    return Object.values(value as Record<string, unknown>).every(
      (entry) => entry === true || entry === false,
    );
  });
}

export const capabilityOverridesCodec: ArgCodec<SessionCapabilityOverrides> =
  objectOf<SessionCapabilityOverrides>({
    mcpServers: booleanMapCodec("a string-keyed boolean map"),
    skills: booleanMapCodec("a string-keyed boolean map"),
  });

export const diagnosticsExportRequestCodec: ArgCodec<DiagnosticsExportRequest> =
  objectOf<DiagnosticsExportRequest>({
    includeTranscripts: bool(),
    destinationPath: nullable(str()),
  });

export const sttTranscribeRequestCodec: ArgCodec<SttTranscribeRequest> =
  objectOf<SttTranscribeRequest>({
    audioBase64: str(),
    language: nullable(str()),
  });

export const branchListOptionsCodec: ArgCodec<BranchListOptions> = objectOf<BranchListOptions>({
  fetchUpstream: optional(bool()),
});

export const checkoutOptionsCodec: ArgCodec<{ create?: boolean }> = objectOf<{
  create?: boolean;
}>({
  create: optional(bool()),
});

export const worktreeReleaseOptionsCodec: ArgCodec<WorktreeReleaseOptions> =
  objectOf<WorktreeReleaseOptions>({
    keepBranch: bool(),
    mergedInto: nullable(str()),
    checkoutOnReturn: optional(nullable(str())),
    requireClean: optional(bool()),
  });

export const rpcFrameCodec: ArgCodec<RpcFrame> = record();

const stringArrayCodec = arrayOf(str());
const openRecordCodec = record();
const recordArrayCodec = arrayOf(openRecordCodec);
export const ompSettingValueCodec: ArgCodec<OmpSettingValue> = {
  expected: "a boolean, finite number, string, string array, object array, or plain object",
  decode(value, path) {
    if (typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") return num().decode(value, path);
    if (Array.isArray(value)) {
      if (value.length === 0) return value as string[];
      return typeof value[0] === "string"
        ? stringArrayCodec.decode(value, path)
        : recordArrayCodec.decode(value, path);
    }
    return openRecordCodec.decode(value, path);
  },
};

export const subagentModelMapCodec: ArgCodec<SubagentModelMap> = {
  expected: "a plain object of safe agent names and model selectors",
  decode(value, path) {
    const fields = record().decode(value, path);
    if (!isSubagentModelMap(fields)) fail(path, "a plain object of safe agent names and model selectors");
    return fields;
  },
};

/**
 * The scoped capability mutation (issue #383), decoded as a strict discriminated
 * union: unknown fields are rejected, so a half-formed mutation can never be
 * silently half-applied — the capabilities.ts mutation-request rule, reused.
 */
export const scopedCapabilityMutationCodec: ArgCodec<ScopedCapabilityMutation> = {
  expected: "a scoped capability mutation",
  decode(value, path) {
    const fields = record().decode(value, path);
    const scopeCwd = nullable(str()).decode(fields["scopeCwd"], `${path}.scopeCwd`);
    const kind = oneOf("tool", "skill-ignore", "skill-gate").decode(fields["kind"], `${path}.kind`);
    if (kind === "tool") {
      exactKeys(fields, ["scopeCwd", "kind", "tool", "enabled"], path);
      return {
        scopeCwd,
        kind,
        tool: str().decode(fields["tool"], `${path}.tool`),
        enabled: bool().decode(fields["enabled"], `${path}.enabled`),
      };
    }
    if (kind === "skill-ignore") {
      exactKeys(fields, ["scopeCwd", "kind", "name", "ignored"], path);
      return {
        scopeCwd,
        kind,
        name: str().decode(fields["name"], `${path}.name`),
        ignored: bool().decode(fields["ignored"], `${path}.ignored`),
      };
    }
    exactKeys(fields, ["scopeCwd", "kind", "key", "enabled"], path);
    return {
      scopeCwd,
      kind,
      key: str().decode(fields["key"], `${path}.key`),
      enabled: bool().decode(fields["enabled"], `${path}.enabled`),
    };
  },
};

const watchdogText: ArgCodec<string> = codec("a string of at most 64 KiB", (v) => typeof v === "string" && v.length <= 65_536);
const watchdogEntryCodec: ArgCodec<WatchdogAdvisorEntry> = {
  expected: "a WATCHDOG advisor entry",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["name", "model", "tools", "instructions", "enabled", "maxNotesPerUpdate"], path);
    return {
      name: watchdogText.decode(f["name"], `${path}.name`),
      model: nullable(watchdogText).decode(f["model"], `${path}.model`),
      tools: nullable(arrayOf(watchdogText)).decode(f["tools"], `${path}.tools`),
      instructions: nullable(watchdogText).decode(f["instructions"], `${path}.instructions`),
      enabled: nullable(bool()).decode(f["enabled"], `${path}.enabled`),
      maxNotesPerUpdate: nullable(num()).decode(f["maxNotesPerUpdate"], `${path}.maxNotesPerUpdate`),
    };
  },
};
const watchdogDocumentCodec: ArgCodec<WatchdogDocument> = {
  expected: "a WATCHDOG document",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["instructions", "maxNotesPerUpdate", "advisors"], path);
    const advisors = arrayOf(watchdogEntryCodec).decode(f["advisors"], `${path}.advisors`);
    if (advisors.length > 64) fail(`${path}.advisors`, "at most 64 entries");
    return {
      instructions: nullable(watchdogText).decode(f["instructions"], `${path}.instructions`),
      maxNotesPerUpdate: nullable(num()).decode(f["maxNotesPerUpdate"], `${path}.maxNotesPerUpdate`),
      advisors,
    };
  },
};

/** The WATCHDOG.yml full-document write (ADR-0039), strict like the capability mutation. */
export const watchdogWriteCodec: ArgCodec<WatchdogWriteRequest> = {
  expected: "a WATCHDOG write request",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["scopeCwd", "scope", "baseHash", "document"], path);
    return {
      scopeCwd: nullable(str()).decode(f["scopeCwd"], `${path}.scopeCwd`),
      scope: oneOf("user", "project").decode(f["scope"], `${path}.scope`),
      baseHash: nullable(str()).decode(f["baseHash"], `${path}.baseHash`),
      document: watchdogDocumentCodec.decode(f["document"], `${path}.document`),
    };
  },
};

const councilText: ArgCodec<string> = codec("a string of at most 64 KiB", (v) => typeof v === "string" && v.length <= 65_536);
const councilMemberCodec: ArgCodec<CouncilMember> = {
  expected: "a Council roster member",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["name", "model", "instructions", "enabled"], path);
    return {
      name: councilText.decode(f["name"], `${path}.name`),
      model: nullable(councilText).decode(f["model"], `${path}.model`),
      instructions: nullable(councilText).decode(f["instructions"], `${path}.instructions`),
      enabled: bool().decode(f["enabled"], `${path}.enabled`),
    };
  },
};
const councilDocumentCodec: ArgCodec<CouncilDocument> = {
  expected: "a Council document",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["instructions", "members", "trial", "trialFullMember"], path);
    const members = arrayOf(councilMemberCodec).decode(f["members"], `${path}.members`);
    if (members.length > 64) fail(`${path}.members`, "at most 64 entries");
    const instructions = nullable(councilText).decode(f["instructions"], `${path}.instructions`);
    const trial = optional(nullable(councilMemberCodec)).decode(f["trial"], `${path}.trial`);
    const trialFullMember = optional(bool()).decode(f["trialFullMember"], `${path}.trialFullMember`);
    // An empty slot stays an absent key, and trial mode omits trialFullMember
    // so pre-switch documents stay byte-identical.
    if (trial === undefined || trial === null) return { instructions, members };
    return trialFullMember === true
      ? { instructions, members, trial, trialFullMember: true }
      : { instructions, members, trial };
  },
};
/** One app-state Council roster save (ADR-0088): null document clears the scope. */
export const councilWriteCodec: ArgCodec<CouncilWriteRequest> = {
  expected: "a Council roster write request",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["scopeCwd", "scope", "document"], path);
    return {
      scopeCwd: nullable(str()).decode(f["scopeCwd"], `${path}.scopeCwd`),
      scope: oneOf("user", "project").decode(f["scope"], `${path}.scope`),
      document: nullable(councilDocumentCodec).decode(f["document"], `${path}.document`),
    };
  },
};

/** One project's Knowledge home (issue #766); an absent vault follows the Default write vault. */
export const knowledgeHomeCodec: ArgCodec<KnowledgeHome> = {
  expected: "a knowledge home",
  decode(value, path) {
    const f = record().decode(value, path);
    exactKeys(f, ["home", "vault"], path);
    const home = oneOf("docs", "vault", "both").decode(f["home"], `${path}.home`);
    const vault = optional(str()).decode(f["vault"], `${path}.vault`);
    if (vault === "") fail(`${path}.vault`, "a non-empty string");
    // No undefined-valued key: isKnowledgeHome rejects { vault: undefined }.
    return vault === undefined ? { home } : { home, vault };
  },
};

/**
 * A Project settings icon request (issue #1000). The picked file's base64 is
 * bounded here (1 MiB of bytes, as base64) so an oversized pick is refused
 * before it is decoded; what the bytes are is the owning instance's check.
 */
export const projectIconRequestCodec: ArgCodec<ProjectIconRequest> = {
  expected: "a project icon request",
  decode(value, path) {
    const f = record().decode(value, path);
    const kind = oneOf("detect", "none", "custom").decode(f["kind"], `${path}.kind`);
    if (kind !== "custom") {
      exactKeys(f, ["kind"], path);
      return { kind };
    }
    exactKeys(f, ["kind", "data"], path);
    const data = shortStr(Math.ceil((1024 * 1024) / 3) * 4).decode(f["data"], `${path}.data`);
    if (data === "") fail(`${path}.data`, "a non-empty string");
    return { kind, data };
  },
};

const browserPaneModifiersCodec = optional(
  arrayOf(oneOf("shift", "control", "alt", "meta", "capsLock", "isKeypad", "left", "middle", "right")),
);
const browserPaneMouseButtonCodec = optional(oneOf("left", "middle", "right"));
/** Finite and within the viewport bound; input beyond it is a malformed tuple, not a clamp. */
const paneCoord: ArgCodec<number> = codec(
  "a pane coordinate",
  (value) => typeof value === "number" && Number.isFinite(value) && value >= -1 && value <= 8192,
);
/** Integer offset into a composition string; bounded like the text it indexes. */
const compositionOffset: ArgCodec<number> = codec(
  "a composition offset",
  (value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 16_384,
);

/**
 * Renderer input into the browser pane (#529): Electron's sendInputEvent
 * unions plus the three non-input verbs, decoded strictly per arm so a
 * half-formed event is rejected, never partially dispatched.
 */
export const browserPaneInputCodec: ArgCodec<BrowserPaneInputEvent> = {
  expected: "a browser pane input event",
  decode(value, path) {
    const fields = record().decode(value, path);
    const type = oneOf(
      "mouseDown",
      "mouseUp",
      "mouseMove",
      "mouseLeave",
      "mouseWheel",
      "keyDown",
      "keyUp",
      "char",
      "insertText",
      "imeSetComposition",
      "edit",
    ).decode(fields["type"], `${path}.type`);
    switch (type) {
      case "mouseDown":
      case "mouseUp":
      case "mouseMove":
      case "mouseLeave":
        exactKeys(fields, ["type", "x", "y", "button", "clickCount", "modifiers"], path);
        return {
          type,
          x: paneCoord.decode(fields["x"], `${path}.x`),
          y: paneCoord.decode(fields["y"], `${path}.y`),
          button: browserPaneMouseButtonCodec.decode(fields["button"], `${path}.button`),
          clickCount: optional(num()).decode(fields["clickCount"], `${path}.clickCount`),
          modifiers: browserPaneModifiersCodec.decode(fields["modifiers"], `${path}.modifiers`),
        };
      case "mouseWheel":
        exactKeys(
          fields,
          ["type", "x", "y", "deltaX", "deltaY", "hasPreciseScrollingDeltas", "modifiers"],
          path,
        );
        return {
          type,
          x: paneCoord.decode(fields["x"], `${path}.x`),
          y: paneCoord.decode(fields["y"], `${path}.y`),
          deltaX: num().decode(fields["deltaX"], `${path}.deltaX`),
          deltaY: num().decode(fields["deltaY"], `${path}.deltaY`),
          hasPreciseScrollingDeltas: bool().decode(
            fields["hasPreciseScrollingDeltas"],
            `${path}.hasPreciseScrollingDeltas`,
          ),
          modifiers: browserPaneModifiersCodec.decode(fields["modifiers"], `${path}.modifiers`),
        };
      case "keyDown":
      case "keyUp":
      case "char":
        exactKeys(fields, ["type", "keyCode", "modifiers"], path);
        return {
          type,
          keyCode: shortStr(64).decode(fields["keyCode"], `${path}.keyCode`),
          modifiers: browserPaneModifiersCodec.decode(fields["modifiers"], `${path}.modifiers`),
        };
      case "insertText":
        exactKeys(fields, ["type", "text"], path);
        return { type, text: shortStr(16_384).decode(fields["text"], `${path}.text`) };
      case "imeSetComposition":
        exactKeys(fields, ["type", "text", "selectionStart", "selectionEnd"], path);
        return {
          type,
          text: shortStr(16_384).decode(fields["text"], `${path}.text`),
          selectionStart: compositionOffset.decode(fields["selectionStart"], `${path}.selectionStart`),
          selectionEnd: compositionOffset.decode(fields["selectionEnd"], `${path}.selectionEnd`),
        };
      case "edit":
        exactKeys(fields, ["type", "command"], path);
        return {
          type,
          command: oneOf("selectAll", "copy", "paste", "cut", "undo", "redo").decode(
            fields["command"],
            `${path}.command`,
          ),
        };
    }
  },
};

export const browserPaneNavigateCodec: ArgCodec<BrowserPaneNavigate> = {
  expected: "a browser pane navigation",
  decode(value, path) {
    const fields = record().decode(value, path);
    const action = oneOf("goto", "back", "forward", "reload", "stop").decode(
      fields["action"],
      `${path}.action`,
    );
    if (action === "goto") {
      exactKeys(fields, ["action", "url"], path);
      return { action, url: shortStr(8_192).decode(fields["url"], `${path}.url`) };
    }
    exactKeys(fields, ["action"], path);
    return { action };
  },
};

const deviceSerialPattern = new RegExp(DEVICE_SERIAL_PATTERN);
const deviceAvdPattern = new RegExp(DEVICE_AVD_PATTERN);
const deviceSerial: ArgCodec<string> = codec(
  "an emulator serial",
  (value) => typeof value === "string" && deviceSerialPattern.test(value),
);
const deviceAvd: ArgCodec<string> = codec(
  "an AVD name",
  (value) => typeof value === "string" && deviceAvdPattern.test(value),
);
const deviceBindingPattern = new RegExp(DEVICE_BINDING_ID_PATTERN);
const deviceBinding: ArgCodec<string> = codec("a binding UUID", (value) => typeof value === "string" && deviceBindingPattern.test(value));
const deviceRevision: ArgCodec<number> = codec("a nonzero u32 geometry revision", (value) => Number.isInteger(value) && (value as number) > 0 && (value as number) <= 0xffff_ffff);
const deviceRotation: ArgCodec<0 | 1 | 2 | 3> = codec("a rotation quadrant", (value) => value === 0 || value === 1 || value === 2 || value === 3);
const deviceProfileId: ArgCodec<string> = codec("a profile ID of 1–128 characters", (value) => {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return false;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0x20 || unit === 0x7f) return false;
  }
  return true;
});
const deviceImagePackage: ArgCodec<string> = codec("an installed system-image package ID", (value) => typeof value === "string" && value.length <= 256 && parseDeviceSystemImagePackage(value) !== null);

/** Device pane controls (#1006): each arm carries exactly its own keys. */
export const devicePaneActionCodec: ArgCodec<DevicePaneAction> = {
  expected: "a device pane action",
  decode(value, path) {
    const fields = record().decode(value, path);
    const action = oneOf("bind", "boot", "create", "rotate", "set-posture", "unbind", "power-off", "refresh").decode(fields["action"], `${path}.action`);
    switch (action) {
      case "bind":
        exactKeys(fields, ["action", "serial"], path);
        return { action, serial: deviceSerial.decode(fields["serial"], `${path}.serial`) };
      case "boot":
        exactKeys(fields, ["action", "avd"], path);
        return { action, avd: deviceAvd.decode(fields["avd"], `${path}.avd`) };
      case "create":
        exactKeys(fields, ["action", "profileId", "imagePackage", "avd"], path);
        return { action, profileId: deviceProfileId.decode(fields["profileId"], `${path}.profileId`), imagePackage: deviceImagePackage.decode(fields["imagePackage"], `${path}.imagePackage`), avd: deviceAvd.decode(fields["avd"], `${path}.avd`) };
      case "rotate":
        exactKeys(fields, ["action", "bindingId", "rotation"], path);
        return { action, bindingId: deviceBinding.decode(fields["bindingId"], `${path}.bindingId`), rotation: deviceRotation.decode(fields["rotation"], `${path}.rotation`) };
      case "set-posture":
        exactKeys(fields, ["action", "bindingId", "posture"], path);
        return { action, bindingId: deviceBinding.decode(fields["bindingId"], `${path}.bindingId`), posture: oneOf("closed", "half-open", "open", "flipped", "tent").decode(fields["posture"], `${path}.posture`) };
      case "unbind":
      case "power-off":
        exactKeys(fields, ["action", "bindingId"], path);
        return { action, bindingId: deviceBinding.decode(fields["bindingId"], `${path}.bindingId`) };
      case "refresh":
        exactKeys(fields, ["action", "bindingId"], path);
        return { action, bindingId: nullable(deviceBinding).decode(fields["bindingId"], `${path}.bindingId`) };
    }
  },
};

/** A unit coordinate over the painted frame; outside [0,1] is malformed, not clamped. */
const deviceUnitCoord: ArgCodec<number> = codec(
  "a unit coordinate",
  (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1,
);
const devicePointer: ArgCodec<number> = codec(
  "a pointer index",
  (value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 9,
);
const deviceWheelDelta: ArgCodec<number> = codec(
  "a wheel delta",
  (value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 10_000,
);

/**
 * Renderer input into the device pane (#1006), decoded strictly per arm so a
 * half-formed event is rejected, never partially injected.
 */
export const devicePaneInputCodec: ArgCodec<DevicePaneInputEvent> = {
  expected: "a device pane input event",
  decode(value, path) {
    const fields = record().decode(value, path);
    const type = oneOf("touch", "wheel", "key", "text", "button").decode(fields["type"], `${path}.type`);
    const identity = { bindingId: deviceBinding.decode(fields["bindingId"], `${path}.bindingId`), geometryRevision: deviceRevision.decode(fields["geometryRevision"], `${path}.geometryRevision`) };
    switch (type) {
      case "touch":
        exactKeys(fields, ["type", "bindingId", "geometryRevision", "phase", "x", "y", "pointer"], path);
        return {
          ...identity,
          type,
          phase: oneOf("down", "move", "up").decode(fields["phase"], `${path}.phase`),
          x: deviceUnitCoord.decode(fields["x"], `${path}.x`),
          y: deviceUnitCoord.decode(fields["y"], `${path}.y`),
          pointer: devicePointer.decode(fields["pointer"], `${path}.pointer`),
        };
      case "wheel":
        exactKeys(fields, ["type", "bindingId", "geometryRevision", "x", "y", "dx", "dy"], path);
        return {
          ...identity,
          type,
          x: deviceUnitCoord.decode(fields["x"], `${path}.x`),
          y: deviceUnitCoord.decode(fields["y"], `${path}.y`),
          dx: deviceWheelDelta.decode(fields["dx"], `${path}.dx`),
          dy: deviceWheelDelta.decode(fields["dy"], `${path}.dy`),
        };
      case "key":
        exactKeys(fields, ["type", "bindingId", "geometryRevision", "phase", "key"], path);
        return {
          ...identity,
          type,
          phase: oneOf("down", "up").decode(fields["phase"], `${path}.phase`),
          key: shortStr(32).decode(fields["key"], `${path}.key`),
        };
      case "text":
        exactKeys(fields, ["type", "bindingId", "geometryRevision", "text"], path);
        return { ...identity, type, text: shortStr(1024).decode(fields["text"], `${path}.text`) };
      case "button":
        exactKeys(fields, ["type", "bindingId", "geometryRevision", "button"], path);
        return { ...identity, type, button: oneOf(...DEVICE_BUTTONS).decode(fields["button"], `${path}.button`) };
    }
  },
};

export const spawnRequestCodec: ArgCodec<SpawnRequest> = {
  expected: "a valid spawn request",
  decode(value, path) {
    try {
      return parseSpawnRequest(value);
    } catch (error) {
      const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
      return fail(path, `${this.expected}${detail}`);
    }
  },
};

/** Fleet dispatch request (issue #899): strict keys and every limit, via the shared parser. The parser's message rides the error so the dialog can show it. */
export const fleetDispatchRequestCodec: ArgCodec<FleetDispatchRequest> = {
  expected: "a valid fleet dispatch request",
  decode(value, path) {
    try {
      return parseFleetDispatchRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Interactive remote session launch (`fleet:spawnInteractive`), via the shared parser. */
export const fleetInteractiveSpawnRequestCodec: ArgCodec<FleetInteractiveSpawnRequest> = {
  expected: "a valid fleet interactive spawn request",
  decode(value, path) {
    try {
      return parseFleetInteractiveSpawnRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Webhook create/update (issue #997): the strict core parsers, so messages are user-facing. */
export const webhookInputCodec: ArgCodec<WebhookInput> = {
  expected: "a valid webhook",
  decode(value, path) {
    try {
      return parseWebhookInput(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};
export const webhookPatchCodec: ArgCodec<WebhookPatch> = {
  expected: "a valid webhook change",
  decode(value, path) {
    try {
      return parseWebhookPatch(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** MCP client create/update (issue #996): the strict core parsers, so messages are user-facing. */
export const mcpClientInputCodec: ArgCodec<McpClientInput> = {
  expected: "a valid MCP client",
  decode(value, path) {
    try {
      return parseMcpClientInput(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};
export const mcpClientPatchCodec: ArgCodec<McpClientPatch> = {
  expected: "a valid MCP client change",
  decode(value, path) {
    try {
      return parseMcpClientPatch(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const placementPreferenceCodec: ArgCodec<PlacementPreference> = oneOf("prefer", "normal", "less", "manual");

/** One rung of the fleet grant ladder (issue #901). */
export const fleetRungCodec: ArgCodec<FleetRung> = oneOf(...FLEET_RUNGS);

/** The claimed requester identity, strictly decoded (same grammar as every parser). */
export const fleetRequesterCodec: ArgCodec<FleetRequester> = {
  expected: "a fleet requester",
  decode(value, path) {
    try {
      return parseFleetRequester(value);
    } catch {
      return fail(path, this.expected);
    }
  },
};

/** Fleet exec (issue #901): strict keys and every limit, via the shared parser. */
export const fleetExecRequestCodec: ArgCodec<FleetExecRequest> = {
  expected: "a valid fleet exec request",
  decode(value, path) {
    try {
      return parseFleetExecRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet project manage (rung 3): clone/register verbs via the shared parser. */
export const fleetProjectManageCodec: ArgCodec<FleetProjectManageRequest> = {
  expected: "a valid fleet project manage request",
  decode(value, path) {
    try {
      return parseFleetProjectManageRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Project copy's file write (issue #992): rung 3; messages name paths, never bytes. */
export const fleetProjectFilesCodec: ArgCodec<FleetProjectFilesRequest> = {
  expected: "a valid fleet project files request",
  decode(value, path) {
    try {
      return parseFleetProjectFilesRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** A grant raise carrying the re-presented join credential; never logged. */
export const fleetGrantRaiseCodec: ArgCodec<FleetGrantRaiseRequest> = {
  expected: "a valid fleet grant raise",
  decode(value, path) {
    const fields = record().decode(value, path);
    exactKeys(fields, ["requester", "targetRung", "credential"], path);
    return {
      requester: fleetRequesterCodec.decode(fields["requester"], `${path}.requester`),
      targetRung: fleetRungCodec.decode(fields["targetRung"], `${path}.targetRung`),
      credential: shortStr(4_096).decode(fields["credential"], `${path}.credential`),
    };
  },
};

/** Detached exec start (issue #905): strict keys and every limit, via the shared parser. */
export const fleetDetachedExecRequestCodec: ArgCodec<FleetDetachedExecRequest> = {
  expected: "a valid fleet detached exec request",
  decode(value, path) {
    try {
      return parseFleetDetachedExecRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Detached exec poll (issue #905), via the shared parser. */
export const fleetExecPollRequestCodec: ArgCodec<FleetExecPollRequest> = {
  expected: "a valid fleet exec poll request",
  decode(value, path) {
    try {
      return parseFleetExecPollRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** A Schedule dialog's request (issue #987), via the shared parser. */
export const scheduledPromptRequestCodec: ArgCodec<ScheduledPromptRequest> = {
  expected: "a valid scheduled prompt",
  decode(value, path) {
    try {
      return parseScheduledPromptRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Wraps a throwing wire parser as a channel codec. */
function parserCodec<T>(expected: string, parse: (value: unknown) => T): ArgCodec<T> {
  return {
    expected,
    decode(value, path) {
      try {
        return parse(value);
      } catch (error) {
        return fail(path, `${expected} (${(error as Error).message})`);
      }
    },
  };
}
export const agentQueryCodec = parserCodec("a valid agent query", parseAgentQuery);
export const agentCommandCodec = parserCodec("a valid agent command", parseAgentCommand);
export const routineInputCodec = parserCodec<RoutineInput>("a valid routine", parseRoutineInput);
export const routinePatchCodec = parserCodec<RoutinePatch>("a valid routine patch", parseRoutinePatch);
export const routineDryRunRequestCodec = parserCodec<RoutineDryRunRequest>("a valid routine dry-run request", parseRoutineDryRunRequest);
export const routineSpendDefaultsCodec = parserCodec<RoutineSpendDefaultsInput>("valid routine spend defaults", parseRoutineSpendDefaults);
export const routineTestScriptRequestCodec = parserCodec<RoutineTestScriptRequest>("a valid routine script test", parseRoutineTestScriptRequest);

/** Fleet terminal open (issue #991): strict keys and cell bounds, via the shared parser. */
export const fleetTerminalOpenRequestCodec: ArgCodec<FleetTerminalOpenRequest> = {
  expected: "a valid fleet terminal open request",
  decode(value, path) {
    try {
      return parseFleetTerminalOpenRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet terminal lease renewal (issue #991), via the shared parser. */
export const fleetTerminalRenewRequestCodec: ArgCodec<FleetTerminalRenewRequest> = {
  expected: "a valid fleet terminal renew request",
  decode(value, path) {
    try {
      return parseFleetTerminalRenewRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet terminal end (issue #991), via the shared parser. */
export const fleetTerminalEndRequestCodec: ArgCodec<FleetTerminalEndRequest> = {
  expected: "a valid fleet terminal end request",
  decode(value, path) {
    try {
      return parseFleetTerminalEndRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** A dispatcher-minted fleet terminal id (issue #991). */
export const fleetTerminalIdCodec: ArgCodec<string> = {
  expected: "a fleet terminal id",
  decode(value, path) {
    try {
      return parseFleetTerminalId(value);
    } catch {
      return fail(path, this.expected);
    }
  },
};
/** A composer's Send at reset request (issue #986). */
export const heldPromptRequestCodec: ArgCodec<HeldPromptRequest> = objectOf<HeldPromptRequest>({
  text: str(),
  preview: str(),
  images: arrayOf(imageAttachmentCodec),
  documents: arrayOf(str()),
  resetAtMs: num(),
});

/** Fleet send (issue #959), via the shared parser. */
export const fleetSendRequestCodec: ArgCodec<FleetSendRequest> = {
  expected: "a valid fleet send request",
  decode(value, path) {
    try {
      return parseFleetSendRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet finish (issue #978), via the shared parser. */
export const fleetFinishRequestCodec: ArgCodec<FleetFinishRequest> = {
  expected: "a valid fleet finish request",
  decode(value, path) {
    try {
      return parseFleetFinishRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet stop/settle (issues #1164, #1165), via the shared parser. */
export const fleetSessionRequestCodec: ArgCodec<FleetSessionRequest> = {
  expected: "a valid fleet session request",
  decode(value, path) {
    try {
      return parseFleetSessionRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Provider key rollout (issue #905). The parser's messages name env names or indexes only, never a value. */
export const fleetProviderKeysRequestCodec: ArgCodec<FleetProviderKeysRequest> = {
  expected: "a valid fleet provider keys request",
  decode(value, path) {
    try {
      return parseFleetProviderKeysRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet remote version update: the local orchestration body (target/action/version). */
export const fleetUpdateRequestCodec: ArgCodec<FleetUpdateRequest> = {
  expected: "a valid fleet update request",
  decode(value, path) {
    try {
      return parseFleetUpdateRequest(value, "fleet update request");
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet remote version update, member leg (proxied), via the shared parser. */
export const fleetUpdateMemberRequestCodec: ArgCodec<FleetUpdateMemberRequest> = {
  expected: "a valid fleet update member request",
  decode(value, path) {
    try {
      return parseFleetUpdateMemberRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet maintenance poll (proxied), via the shared parser. */
export const fleetUpdatePollRequestCodec: ArgCodec<FleetUpdatePollRequest> = {
  expected: "a valid fleet update poll request",
  decode(value, path) {
    try {
      return parseFleetUpdatePollRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

/** Fleet git-bundle sync (Phase 6): strict codecs via shared parsers. */
export const fleetGitHasCommitRequestCodec: ArgCodec<FleetGitHasCommitRequest> = {
  expected: "a valid fleet git hasCommit request",
  decode(value, path) {
    try {
      return parseFleetGitHasCommitRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePushStartRequestCodec: ArgCodec<FleetGitBundlePushStartRequest> = {
  expected: "a valid fleet git bundle pushStart request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePushStartRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePushChunkRequestCodec: ArgCodec<FleetGitBundlePushChunkRequest> = {
  expected: "a valid fleet git bundle pushChunk request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePushChunkRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePushFinishRequestCodec: ArgCodec<FleetGitBundlePushFinishRequest> = {
  expected: "a valid fleet git bundle pushFinish request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePushFinishRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePullStartRequestCodec: ArgCodec<FleetGitBundlePullStartRequest> = {
  expected: "a valid fleet git bundle pullStart request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePullStartRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePullChunkRequestCodec: ArgCodec<FleetGitBundlePullChunkRequest> = {
  expected: "a valid fleet git bundle pullChunk request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePullChunkRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

export const fleetGitBundlePullAbortRequestCodec: ArgCodec<FleetGitBundlePullAbortRequest> = {
  expected: "a valid fleet git bundle pullAbort request",
  decode(value, path) {
    try {
      return parseFleetGitBundlePullAbortRequest(value);
    } catch (error) {
      return fail(path, `${this.expected} (${(error as Error).message})`);
    }
  },
};

function sessionHandoffCodec<T>(expected: string, parse: (value: unknown) => T): ArgCodec<T> {
  return {
    expected,
    decode(value, path) {
      try {
        return parse(value);
      } catch (error) {
        return fail(path, `${this.expected} (${(error as Error).message})`);
      }
    },
  };
}

export const sessionHandoffPreviewRequestCodec: ArgCodec<SessionHandoffPreviewRequest> =
  sessionHandoffCodec("a valid session handoff preview request", parseSessionHandoffPreviewRequest);

export const continueOnHostRequestCodec: ArgCodec<ContinueOnHostRequest> =
  sessionHandoffCodec("a valid continue on host request", parseContinueOnHostRequest);

export const sessionHandoffInfoRequestCodec: ArgCodec<SessionHandoffInfoRequest> =
  sessionHandoffCodec("a valid session handoff info request", parseSessionHandoffInfoRequest);

export const sessionHandoffStopRequestCodec: ArgCodec<SessionHandoffStopRequest> =
  sessionHandoffCodec("a valid session handoff stop request", parseSessionHandoffStopRequest);

export const sessionHandoffGitOpenRequestCodec: ArgCodec<SessionHandoffGitOpenRequest> =
  sessionHandoffCodec("a valid session handoff git-open request", parseSessionHandoffGitOpenRequest);

export const sessionHandoffPreflightRequestCodec: ArgCodec<SessionHandoffPreflightRequest> =
  sessionHandoffCodec("a valid session handoff preflight request", parseSessionHandoffPreflightRequest);

export const sessionHandoffGitCleanupRequestCodec: ArgCodec<SessionHandoffGitCleanupRequest> =
  sessionHandoffCodec("a valid session handoff git cleanup request", parseSessionHandoffGitCleanupRequest);

export const sessionHandoffFinishRequestCodec: ArgCodec<SessionHandoffFinishRequest> =
  sessionHandoffCodec("a valid session handoff finish request", parseSessionHandoffFinishRequest);

export const sessionHandoffMarkMovedRequestCodec: ArgCodec<SessionHandoffMarkMovedRequest> =
  sessionHandoffCodec("a valid session handoff mark-moved request", parseSessionHandoffMarkMovedRequest);

export const fleetPullBranchOptionsCodec: ArgCodec<FleetPullBranchOptions> = {
  expected: "fleet pull branch options",
  decode(value, path) {
    const fields = record().decode(value, path);
    exactKeys(fields, ["includeDirty"], path);
    return {
      ...(fields["includeDirty"] === undefined
        ? {}
        : { includeDirty: bool().decode(fields["includeDirty"], `${path}.includeDirty`) }),
    };
  },
};

/** A fleet machine key: "local" or a remote instance id, 1–64 characters. */
export const machineKeyCodec: ArgCodec<string> = codec(
  "a machine key of 1 to 64 characters",
  (value) => typeof value === "string" && value.length >= 1 && value.length <= 64,
);

const SWARM_START_TITLE_MAX_CHARS = 512;
const SWARM_START_KICKOFF_CONTEXT_MAX_BYTES = 524_288;
const swarmStartUtf8Encoder = new TextEncoder();

/** Optional start overrides for `/swarm` (ADR-0103, #1492). */
export const swarmStartOptionsCodec: ArgCodec<SwarmStartOptions> = {
  expected: "a valid swarm start options object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    for (const key of Object.keys(value)) {
      if (
        key !== "approvalMode" &&
        key !== "spendCapUsd" &&
        key !== "title" &&
        key !== "kickoffContext" &&
        key !== "preserveSessionModel" &&
        key !== "roleModels"
      ) {
        return fail(path, `${this.expected} (unknown field ${key})`);
      }
    }
    const out: SwarmStartOptions = {};
    if ("approvalMode" in value && value.approvalMode !== undefined) {
      if (value.approvalMode === null) {
        out.approvalMode = null;
      } else if (typeof value.approvalMode === "string" && (APPROVAL_MODES as readonly string[]).includes(value.approvalMode)) {
        out.approvalMode = value.approvalMode as SwarmStartOptions["approvalMode"];
      } else {
        return fail(`${path}.approvalMode`, "a valid approval mode or null");
      }
    }
    if ("spendCapUsd" in value && value.spendCapUsd !== undefined) {
      if (value.spendCapUsd === null) {
        out.spendCapUsd = null;
      } else if (typeof value.spendCapUsd === "number" && Number.isFinite(value.spendCapUsd) && value.spendCapUsd > 0) {
        out.spendCapUsd = value.spendCapUsd;
      } else {
        return fail(`${path}.spendCapUsd`, "a positive finite USD amount or null");
      }
    }
    if ("title" in value && value.title !== undefined) {
      if (value.title === null) {
        out.title = null;
      } else if (typeof value.title === "string" && value.title.length <= SWARM_START_TITLE_MAX_CHARS) {
        out.title = value.title;
      } else {
        return fail(`${path}.title`, `a string of at most ${SWARM_START_TITLE_MAX_CHARS} characters or null`);
      }
    }
    if ("kickoffContext" in value && value.kickoffContext !== undefined) {
      if (value.kickoffContext === null) {
        out.kickoffContext = null;
      } else if (
        typeof value.kickoffContext === "string" &&
        swarmStartUtf8Encoder.encode(value.kickoffContext).byteLength <= SWARM_START_KICKOFF_CONTEXT_MAX_BYTES
      ) {
        out.kickoffContext = value.kickoffContext;
      } else {
        return fail(`${path}.kickoffContext`, `a UTF-8 string of at most ${SWARM_START_KICKOFF_CONTEXT_MAX_BYTES} bytes or null`);
      }
    }
    if ("preserveSessionModel" in value && value.preserveSessionModel !== undefined) {
      if (typeof value.preserveSessionModel === "boolean") {
        out.preserveSessionModel = value.preserveSessionModel;
      } else {
        return fail(`${path}.preserveSessionModel`, "a boolean");
      }
    }
    if ("roleModels" in value && value.roleModels !== undefined) {
      if (value.roleModels === null) {
        out.roleModels = null;
      } else {
        out.roleModels = swarmRoleModelsCodec.decode(value.roleModels, `${path}.roleModels`);
      }
    }
    return out;
  },
};

/** Optional resume overrides for a paused `/swarm` (ADR-0103, #1504). */
export const swarmResumeOptionsCodec: ArgCodec<SwarmResumeOptions> = {
  expected: "a valid swarm resume options object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    for (const key of Object.keys(value)) {
      if (key !== "spendCapUsd") {
        return fail(path, `${this.expected} (unknown field ${key})`);
      }
    }
    const out: SwarmResumeOptions = {};
    if ("spendCapUsd" in value && value.spendCapUsd !== undefined) {
      if (value.spendCapUsd === null) {
        out.spendCapUsd = null;
      } else if (typeof value.spendCapUsd === "number" && Number.isFinite(value.spendCapUsd) && value.spendCapUsd > 0) {
        out.spendCapUsd = value.spendCapUsd;
      } else {
        return fail(`${path}.spendCapUsd`, "a positive finite USD amount or null");
      }
    }
    return out;
  },
};

/** Per-role default model selectors for `/swarm` (`coordinator`, `worker`, `verifier`). */
export const swarmRoleModelsCodec: ArgCodec<SwarmRoleModels> = {
  expected: "a valid swarm role models object ({ coordinator, worker, verifier })",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    const allowed = new Set<string>(SWARM_ROLES);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) {
        return fail(path, `${this.expected} (unknown role ${key})`);
      }
    }
    const out: SwarmRoleModels = {
      coordinator: null,
      worker: null,
      verifier: null,
    };
    for (const role of SWARM_ROLES) {
      const raw = value[role];
      if (raw === null || raw === undefined) {
        out[role] = null;
        continue;
      }
      if (typeof raw !== "string") {
        return fail(`${path}.${role}`, "a provider/model-id[:level] selector or null");
      }
      const normalized = normalizeSwarmRoleModelSelector(raw);
      if (normalized === null) {
        return fail(`${path}.${role}`, "a valid provider/model-id[:level] selector or null");
      }
      out[role] = normalized;
    }
    return out;
  },
};

/** Positive finite USD spend cap for `/swarm` defaults (> 0 and <= 1000). */
export const swarmDefaultSpendCapUsdCodec: ArgCodec<number> = codec(
  "a finite USD amount > 0 and <= 1000",
  (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000,
);

/** Remote swarm worker tool reply relayed from coordinator back to worker host. */
export const swarmWorkerToolReplyCodec: ArgCodec<SwarmWorkerToolReplyPayload> = {
  expected: "a valid swarm worker tool reply payload",
  decode(value, path) {
    const fields = record().decode(value, path);
    exactKeys(fields, ["callId", "result"], path);
    const callId = str().decode(fields["callId"], `${path}.callId`);
    if (callId.length === 0 || callId.length > 128) {
      fail(`${path}.callId`, "a non-empty callId of at most 128 characters");
    }
    const res = record().decode(fields["result"], `${path}.result`);
    const ok = bool().decode(res["ok"], `${path}.result.ok`);
    if (ok) {
      exactKeys(res, ["ok", "text"], `${path}.result`);
      return {
        callId,
        result: { ok: true, text: str().decode(res["text"], `${path}.result.text`) },
      };
    }
    exactKeys(res, ["ok", "error"], `${path}.result`);
    return {
      callId,
      result: { ok: false, error: str().decode(res["error"], `${path}.result.error`) },
    };
  },
};

/** Per-project MCP server preference override (`default` | `enabled` | `disabled`). */
export const projectMcpPreferenceCodec = oneOf("default", "enabled", "disabled");

/* ------------------------------------------- Customizations Store (#1641) */

function decodeCustomizationScope(value: unknown, path: string): CustomizationScope {
  if (!isObject(value)) return fail(path, "a customization scope ({ kind: 'user' | 'project' })");
  if (value.kind === "user") return { kind: "user" };
  if (value.kind === "project") {
    if (typeof value.projectCwd !== "string" || value.projectCwd.trim().length === 0) {
      return fail(`${path}.projectCwd`, "a non-empty project path");
    }
    return { kind: "project", projectCwd: value.projectCwd };
  }
  return fail(`${path}.kind`, "'user' or 'project'");
}

function decodeStringRecord(value: unknown, path: string): Record<string, string> {
  if (!isObject(value)) return fail(path, "a string-to-string record");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") return fail(`${path}.${k}`, "a string");
    out[k] = v;
  }
  return out;
}

export const customizationsSourcePrefsCodec: ArgCodec<CustomizationsSourcePrefs> = {
  expected: "a customizations source prefs object ({ githubMcp, skillsSh, skillshare })",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.githubMcp !== "boolean") return fail(`${path}.githubMcp`, "a boolean");
    if (typeof value.skillsSh !== "boolean") return fail(`${path}.skillsSh`, "a boolean");
    if (typeof value.skillshare !== "boolean") return fail(`${path}.skillshare`, "a boolean");
    return {
      githubMcp: value.githubMcp,
      skillsSh: value.skillsSh,
      skillshare: value.skillshare,
    };
  },
};

export const customizationsBrowseGithubMcpCodec: ArgCodec<CustomizationsBrowseGithubMcpRequest> = {
  expected: "a GitHub MCP browse request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    const out: CustomizationsBrowseGithubMcpRequest = {};
    if (value.cursor !== undefined && value.cursor !== null) {
      if (typeof value.cursor !== "string") return fail(`${path}.cursor`, "a string or null");
      out.cursor = value.cursor;
    }
    if (value.search !== undefined && value.search !== null) {
      if (typeof value.search !== "string") return fail(`${path}.search`, "a string or null");
      out.search = value.search;
    }
    if (value.limit !== undefined && value.limit !== null) {
      if (typeof value.limit !== "number" || !Number.isFinite(value.limit)) {
        return fail(`${path}.limit`, "a finite number or null");
      }
      out.limit = value.limit;
    }
    if (value.refresh !== undefined) {
      if (typeof value.refresh !== "boolean") return fail(`${path}.refresh`, "a boolean");
      out.refresh = value.refresh;
    }
    return out;
  },
};

export const customizationsBrowseSkillsShCodec: ArgCodec<CustomizationsBrowseSkillsShRequest> = {
  expected: "a skills.sh browse request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    const out: CustomizationsBrowseSkillsShRequest = {};
    if (value.feed !== undefined) {
      if (value.feed !== "all-time" && value.feed !== "trending") {
        return fail(`${path}.feed`, "'all-time' or 'trending'");
      }
      out.feed = value.feed;
    }
    if (value.page !== undefined) {
      if (typeof value.page !== "number" || !Number.isFinite(value.page)) {
        return fail(`${path}.page`, "a finite number");
      }
      out.page = value.page;
    }
    if (value.search !== undefined && value.search !== null) {
      if (typeof value.search !== "string") return fail(`${path}.search`, "a string or null");
      out.search = value.search;
    }
    if (value.limit !== undefined && value.limit !== null) {
      if (typeof value.limit !== "number" || !Number.isFinite(value.limit)) {
        return fail(`${path}.limit`, "a finite number or null");
      }
      out.limit = value.limit;
    }
    if (value.refresh !== undefined) {
      if (typeof value.refresh !== "boolean") return fail(`${path}.refresh`, "a boolean");
      out.refresh = value.refresh;
    }
    return out;
  },
};

export const customizationsPreviewSkillsShCodec: ArgCodec<CustomizationsPreviewSkillsShRequest> = {
  expected: "a skills.sh preview request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.repo !== "string" || value.repo.trim().length === 0) {
      return fail(`${path}.repo`, "a non-empty repo string");
    }
    if (typeof value.skillId !== "string" || value.skillId.trim().length === 0) {
      return fail(`${path}.skillId`, "a non-empty skillId string");
    }
    return {
      repo: value.repo,
      skillId: value.skillId,
      scope: decodeCustomizationScope(value.scope, `${path}.scope`),
    };
  },
};

function isSafeSkillsShRelPath(value: string): boolean {
  if (value.length === 0 || value.startsWith("/") || value.includes("\\") || value.includes("\0")) {
    return false;
  }
  return value.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export const customizationsReadSkillsShFileCodec: ArgCodec<CustomizationsReadSkillsShFileRequest> = {
  expected: "a skills.sh file read request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.repo !== "string" || value.repo.trim().length === 0) {
      return fail(`${path}.repo`, "a non-empty repo string");
    }
    if (typeof value.commit !== "string" || !GIT_SHA.test(value.commit)) {
      return fail(`${path}.commit`, "a 40-hex commit SHA");
    }
    if (typeof value.rootPath !== "string" || !isSafeSkillsShRelPath(value.rootPath)) {
      return fail(`${path}.rootPath`, "a safe relative root path");
    }
    if (typeof value.relPath !== "string" || !isSafeSkillsShRelPath(value.relPath)) {
      return fail(`${path}.relPath`, "a safe relative file path");
    }
    if (typeof value.expectedSha !== "string" || !GIT_SHA.test(value.expectedSha)) {
      return fail(`${path}.expectedSha`, "a 40-hex blob SHA");
    }
    return {
      repo: value.repo,
      commit: value.commit,
      rootPath: value.rootPath,
      relPath: value.relPath,
      expectedSha: value.expectedSha,
    };
  },
};

export const customizationsBrowseSkillshareCodec: ArgCodec<CustomizationsBrowseSkillshareRequest> = {
  expected: "a skillshare browse request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.query !== "string") return fail(`${path}.query`, "a string");
    const out: CustomizationsBrowseSkillshareRequest = { query: value.query };
    if (value.projectCwd !== undefined && value.projectCwd !== null) {
      if (typeof value.projectCwd !== "string") return fail(`${path}.projectCwd`, "a string or null");
      out.projectCwd = value.projectCwd;
    }
    return out;
  },
};

export const customizationsDiscoverPluginsCodec: ArgCodec<CustomizationsDiscoverPluginsRequest> = {
  expected: "a plugin discover request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    const out: CustomizationsDiscoverPluginsRequest = {};
    if (value.marketplace !== undefined && value.marketplace !== null) {
      if (typeof value.marketplace !== "string") return fail(`${path}.marketplace`, "a string or null");
      out.marketplace = value.marketplace;
    }
    if (value.query !== undefined && value.query !== null) {
      if (typeof value.query !== "string") return fail(`${path}.query`, "a string or null");
      out.query = value.query;
    }
    if (value.projectCwd !== undefined && value.projectCwd !== null) {
      if (typeof value.projectCwd !== "string") return fail(`${path}.projectCwd`, "a string or null");
      out.projectCwd = value.projectCwd;
    }
    if (value.refresh !== undefined) {
      if (typeof value.refresh !== "boolean") return fail(`${path}.refresh`, "a boolean");
      out.refresh = value.refresh;
    }
    return out;
  },
};

export const customizationsManageMarketplaceCodec: ArgCodec<CustomizationsManageMarketplaceRequest> = {
  expected: "a marketplace manage request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (value.action !== "add" && value.action !== "remove" && value.action !== "update") {
      return fail(`${path}.action`, "'add', 'remove', or 'update'");
    }
    const out: CustomizationsManageMarketplaceRequest = { action: value.action };
    if (value.target !== undefined && value.target !== null) {
      if (typeof value.target !== "string") return fail(`${path}.target`, "a string or null");
      out.target = value.target;
    }
    if (value.projectCwd !== undefined && value.projectCwd !== null) {
      if (typeof value.projectCwd !== "string") return fail(`${path}.projectCwd`, "a string or null");
      out.projectCwd = value.projectCwd;
    }
    return out;
  },
};

export const mcpUpsertServerCodec: ArgCodec<McpUpsertServerRequest> = {
  expected: "an MCP upsert server request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (value.projectCwd !== null && typeof value.projectCwd !== "string") {
      return fail(`${path}.projectCwd`, "a string or null");
    }
    if (typeof value.name !== "string" || value.name.length === 0) {
      return fail(`${path}.name`, "a non-empty string");
    }
    if (value.transport !== "http" && value.transport !== "sse" && value.transport !== "stdio") {
      return fail(`${path}.transport`, "'http', 'sse', or 'stdio'");
    }
    const out: McpUpsertServerRequest = {
      projectCwd: value.projectCwd,
      scope: decodeCustomizationScope(value.scope, `${path}.scope`),
      name: value.name,
      transport: value.transport,
    };
    if (value.url !== undefined) {
      if (typeof value.url !== "string") return fail(`${path}.url`, "a string");
      out.url = value.url;
    }
    if (value.headers !== undefined) {
      out.headers = decodeStringRecord(value.headers, `${path}.headers`);
    }
    if (value.command !== undefined) {
      if (typeof value.command !== "string") return fail(`${path}.command`, "a string");
      out.command = value.command;
    }
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || !value.args.every((a) => typeof a === "string")) {
        return fail(`${path}.args`, "a string array");
      }
      out.args = value.args;
    }
    if (value.env !== undefined) {
      out.env = decodeStringRecord(value.env, `${path}.env`);
    }
    if (value.overwrite !== undefined) {
      if (typeof value.overwrite !== "boolean") return fail(`${path}.overwrite`, "a boolean");
      out.overwrite = value.overwrite;
    }
    return out;
  },
};

export const mcpRemoveServerCodec: ArgCodec<McpRemoveServerRequest> = {
  expected: "an MCP remove server request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (value.projectCwd !== null && typeof value.projectCwd !== "string") {
      return fail(`${path}.projectCwd`, "a string or null");
    }
    if (typeof value.name !== "string" || value.name.length === 0) {
      return fail(`${path}.name`, "a non-empty string");
    }
    return {
      projectCwd: value.projectCwd,
      scope: decodeCustomizationScope(value.scope, `${path}.scope`),
      name: value.name,
    };
  },
};

export const customizationsPluginActionCodec: ArgCodec<CustomizationsPluginActionRequest> = {
  expected: "a plugin action request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (
      value.action !== "install" &&
      value.action !== "uninstall" &&
      value.action !== "enable" &&
      value.action !== "disable" &&
      value.action !== "upgrade"
    ) {
      return fail(`${path}.action`, "'install', 'uninstall', 'enable', 'disable', or 'upgrade'");
    }
    if (typeof value.pluginId !== "string" || value.pluginId.trim().length === 0) {
      return fail(`${path}.pluginId`, "a non-empty pluginId string");
    }
    const out: CustomizationsPluginActionRequest = {
      action: value.action,
      pluginId: value.pluginId,
    };
    if (value.scope !== undefined) {
      out.scope = decodeCustomizationScope(value.scope, `${path}.scope`);
    }
    if (value.dryRun !== undefined) {
      if (typeof value.dryRun !== "boolean") return fail(`${path}.dryRun`, "a boolean");
      out.dryRun = value.dryRun;
    }
    if (value.force !== undefined) {
      if (typeof value.force !== "boolean") return fail(`${path}.force`, "a boolean");
      out.force = value.force;
    }
    if (value.projectCwd !== undefined && value.projectCwd !== null) {
      if (typeof value.projectCwd !== "string") return fail(`${path}.projectCwd`, "a string or null");
      out.projectCwd = value.projectCwd;
    }
    return out;
  },
};

export const customizationsInstallSkillsShCodec: ArgCodec<CustomizationsInstallSkillsShRequest> = {
  expected: "a skills.sh install request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.repo !== "string" || value.repo.trim().length === 0) {
      return fail(`${path}.repo`, "a non-empty repo string");
    }
    if (typeof value.skillId !== "string" || value.skillId.trim().length === 0) {
      return fail(`${path}.skillId`, "a non-empty skillId string");
    }
    if (typeof value.commit !== "string" || value.commit.trim().length === 0) {
      return fail(`${path}.commit`, "a non-empty commit SHA string");
    }
    const out: CustomizationsInstallSkillsShRequest = {
      repo: value.repo,
      skillId: value.skillId,
      commit: value.commit,
      scope: decodeCustomizationScope(value.scope, `${path}.scope`),
    };
    if (value.overwrite !== undefined) {
      if (typeof value.overwrite !== "boolean") return fail(`${path}.overwrite`, "a boolean");
      out.overwrite = value.overwrite;
    }
    return out;
  },
};

export const customizationsRemoveLocalSkillCodec: ArgCodec<CustomizationsRemoveLocalSkillRequest> = {
  expected: "a remove local skill request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (typeof value.skillId !== "string" || value.skillId.trim().length === 0) {
      return fail(`${path}.skillId`, "a non-empty skillId string");
    }
    return {
      skillId: value.skillId,
      scope: decodeCustomizationScope(value.scope, `${path}.scope`),
    };
  },
};

export const customizationsSkillshareActionCodec: ArgCodec<CustomizationsSkillshareActionRequest> = {
  expected: "a skillshare action request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    if (value.action !== "install" && value.action !== "uninstall" && value.action !== "update") {
      return fail(`${path}.action`, "'install', 'uninstall', or 'update'");
    }
    if (typeof value.spec !== "string" || value.spec.trim().length === 0) {
      return fail(`${path}.spec`, "a non-empty spec string");
    }
    const out: CustomizationsSkillshareActionRequest = {
      action: value.action,
      spec: value.spec,
    };
    if (value.allowScripts !== undefined) {
      if (typeof value.allowScripts !== "boolean") return fail(`${path}.allowScripts`, "a boolean");
      out.allowScripts = value.allowScripts;
    }
    if (value.scope !== undefined) {
      out.scope = decodeCustomizationScope(value.scope, `${path}.scope`);
    }
    if (value.projectCwd !== undefined && value.projectCwd !== null) {
      if (typeof value.projectCwd !== "string") return fail(`${path}.projectCwd`, "a string or null");
      out.projectCwd = value.projectCwd;
    }
    return out;
  },
};

export const planReviewLoopModeCodec: ArgCodec<PlanReviewLoopMode> = oneOf("off", "manual", "on");

export const planReviewLoopMaxExchangesCodec: ArgCodec<number> = codec(
  `an integer between ${PLAN_REVIEW_MIN_EXCHANGES} and ${PLAN_REVIEW_MAX_EXCHANGES}`,
  isValidPlanReviewMaxExchanges,
);

export const settledRetentionDaysCodec: ArgCodec<number> = codec(
  `an integer between ${SETTLED_RETENTION_MIN_DAYS} and ${SETTLED_RETENTION_MAX_DAYS}`,
  isValidSettledRetentionDays,
);

export const startLinkedPlanBuildRequestCodec: ArgCodec<StartLinkedPlanBuildRequest> = {
  expected: "a startLinkedPlanBuild request",
  decode(value, path) {
    if (!isObject(value)) return fail(path, this.expected);
    exactKeys(
      value,
      ["planImplementationSource", "advisor", "advisorModel", "cols", "rows", "worktreeMint"],
      path,
    );
    if (!isObject(value.planImplementationSource)) {
      return fail(`${path}.planImplementationSource`, "a PlanImplementationSource object");
    }
    const src = value.planImplementationSource;
    exactKeys(src, ["sourceTabId", "planFilePath", "planTitle"], `${path}.planImplementationSource`);
    if (typeof src.sourceTabId !== "string" || src.sourceTabId.length === 0) {
      return fail(`${path}.planImplementationSource.sourceTabId`, "a non-empty string");
    }
    if (typeof src.planFilePath !== "string" || src.planFilePath.length === 0) {
      return fail(`${path}.planImplementationSource.planFilePath`, "a non-empty string");
    }
    if (typeof src.planTitle !== "string") {
      return fail(`${path}.planImplementationSource.planTitle`, "a string");
    }
    const planImplementationSource: PlanImplementationSource = {
      sourceTabId: src.sourceTabId,
      planFilePath: src.planFilePath,
      planTitle: src.planTitle,
    };
    if (typeof value.advisor !== "boolean") return fail(`${path}.advisor`, "a boolean");
    let advisorModel: string | null | undefined;
    if (value.advisorModel !== undefined) {
      if (value.advisorModel !== null && typeof value.advisorModel !== "string") {
        return fail(`${path}.advisorModel`, "a string or null");
      }
      advisorModel = value.advisorModel;
    }
    if (typeof value.cols !== "number" || !Number.isFinite(value.cols)) {
      return fail(`${path}.cols`, "a finite number");
    }
    if (typeof value.rows !== "number" || !Number.isFinite(value.rows)) {
      return fail(`${path}.rows`, "a finite number");
    }
    let worktreeMint: StartLinkedPlanBuildWorktreeMint | null = null;
    if (value.worktreeMint !== null) {
      if (!isObject(value.worktreeMint)) return fail(`${path}.worktreeMint`, "an object or null");
      const m = value.worktreeMint;
      exactKeys(m, ["branch", "base", "fromNewBase", "existingBranch"], `${path}.worktreeMint`);
      if (typeof m.branch !== "string" || m.branch.trim().length === 0) {
        return fail(`${path}.worktreeMint.branch`, "a non-empty string");
      }
      if (m.base !== null && typeof m.base !== "string") {
        return fail(`${path}.worktreeMint.base`, "a string or null");
      }
      if (m.fromNewBase !== undefined && typeof m.fromNewBase !== "boolean") {
        return fail(`${path}.worktreeMint.fromNewBase`, "a boolean");
      }
      if (m.existingBranch !== undefined && typeof m.existingBranch !== "boolean") {
        return fail(`${path}.worktreeMint.existingBranch`, "a boolean");
      }
      worktreeMint = {
        branch: m.branch,
        base: m.base,
        ...(m.fromNewBase !== undefined ? { fromNewBase: m.fromNewBase } : {}),
        ...(m.existingBranch !== undefined ? { existingBranch: m.existingBranch } : {}),
      };
    }
    return {
      planImplementationSource,
      advisor: value.advisor,
      ...(advisorModel !== undefined ? { advisorModel } : {}),
      cols: value.cols,
      rows: value.rows,
      worktreeMint,
    };
  },
};

export const hostToolGroupCodec = codec<HostToolGroup>(
  'one of "renderUi", "renderHtml", "sessionTools", "projectTools"',
  isHostToolGroup,
);

export const hostToolPreferenceCodec = codec<HostToolPreference>(
  'one of "inherit", "enabled", "disabled"',
  isHostToolPreference,
);

function reviewLabel(max: number): ArgCodec<string> {
  return codec("a bounded review identifier", value =>
    typeof value === "string" && value.length <= max && value.trim() !== "" && !/\p{Cc}/u.test(value));
}
export const reviewTabCodec = reviewLabel(512);
const reviewId = codec<string>("a review UUID", isReviewId);
const reviewHash = codec<string>("a review hash", isReviewHash);
const reviewIndex = codec<number>("a nonnegative index", value => Number.isSafeInteger(value) && Number(value) >= 0);
const reviewLine = codec<number>("a positive line", value => Number.isSafeInteger(value) && Number(value) > 0);
const reviewBranch = objectOf({ kind: lit("branch"), path: reviewLabel(1024) });
const reviewTurn = objectOf({
  kind: lit("turn"), toolCallId: reviewLabel(512), spawnId: nullable(reviewLabel(128)), fileIndex: reviewIndex,
});
const reviewSource: ArgCodec<ReviewSource> = {
  expected: "a review source",
  decode(value, path) {
    return (isPlainRecord(value) && value.kind === "branch" ? reviewBranch : reviewTurn).decode(value, path);
  },
};
const rangeFields = objectOf<ReviewRange>({
  source: reviewSource, revision: reviewHash, side: oneOf("old", "new"),
  firstRow: reviewIndex, lastRow: reviewIndex, startLine: reviewLine, endLine: reviewLine, quoteHash: reviewHash,
});
const reviewRangeCodec: ArgCodec<ReviewRange> = {
  expected: "an ordered review range of at most 100 lines",
  decode(value, path) {
    const range = rangeFields.decode(value, path);
    const span = range.endLine - range.startLine;
    if (span < 0 || span >= 100 || range.lastRow - range.firstRow < span) fail(path, this.expected);
    return range;
  },
};
const reviewBatch = arrayOf(reviewRangeCodec);
export const reviewRangesCodec: ArgCodec<ReviewRange[]> = {
  expected: "at most 100 review ranges",
  decode(value, path) {
    if (!Array.isArray(value) || value.length > 100) fail(path, this.expected);
    return reviewBatch.decode(value, path);
  },
};
const reviewText = codec<string>("a nonempty review comment of at most 4096 characters", value =>
  typeof value === "string" && value.length <= 4096 && value.trim() !== "" && !value.includes("\0"));
const reviewOp = { epoch: reviewId, opId: reviewId };
const reviewPost = objectOf({ ...reviewOp, kind: lit("post"), range: reviewRangeCodec, text: reviewText });
const reviewReply = objectOf({ ...reviewOp, kind: lit("reply"), threadId: reviewId, text: reviewText });
const reviewStatus = objectOf({
  ...reviewOp, kind: oneOf("resolve", "reopen"), threadId: reviewId, expectedVersion: reviewIndex,
});
export const reviewEditCodec: ArgCodec<ReviewEdit> = {
  expected: "a review edit",
  decode(value, path) {
    if (!isPlainRecord(value)) fail(path, this.expected);
    switch (value.kind) {
      case "post": return reviewPost.decode(value, path);
      case "reply": return reviewReply.decode(value, path);
      default: return reviewStatus.decode(value, path);
    }
  },
};

const sharedDocIdCheck = codec<string>("an opaque shared document id", (v) => isSharedDocId(v));
export const sharedDocIdCodec: ArgCodec<string> = sharedDocIdCheck;
export const sharedDocUuidCodec: ArgCodec<string> = codec<string>("a UUID", (v) => isDocEpoch(v));
const sharedDocHashCodec: ArgCodec<string> = codec<string>("a SHA-256 hex digest", (v) => isSharedDocHash(v));
const sharedDocTextCodec = codec<string>(
  `a string of at most ${SHARED_DOC_TEXT_MAX} characters`,
  (v) => typeof v === "string" && v.length <= SHARED_DOC_TEXT_MAX && !v.includes("\0"),
);
const sharedDocTitleCodec = codec<string>(
  `a display title of at most ${SHARED_DOC_TITLE_MAX} characters`,
  (v) => typeof v === "string" && v.length <= SHARED_DOC_TITLE_MAX && !/[%`\r\n\0]/.test(v),
);
const sharedDocAuthorCodec: ArgCodec<DocAuthor> = objectOf<DocAuthor>({
  key: codec<string>("a bounded author key", (v) => typeof v === "string" && v.length > 0 && v.length <= 128),
  name: codec<string>("a bounded author name", (v) => typeof v === "string" && v.length <= 64),
  kind: oneOf("host", "guest", "member"),
});
const sharedDocNonNegInt = (max: number): ArgCodec<number> =>
  codec<number>(`an integer from 0 to ${max}`, (v) => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max);
const sharedDocContextCodec = objectOf<SharedDocOp["context"]>({
  before: codec<string>("context before the edit", (v) => typeof v === "string" && v.length <= SHARED_DOC_CONTEXT_MAX),
  after: codec<string>("context after the edit", (v) => typeof v === "string" && v.length <= SHARED_DOC_CONTEXT_MAX),
  offset: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
});
const sharedDocUndoGroupCodec = objectOf<NonNullable<SharedDocOp["undoGroup"]>>({
  groupId: sharedDocUuidCodec,
  before: sharedDocTextCodec,
  after: sharedDocTextCodec,
});
export const sharedDocOpCodec: ArgCodec<SharedDocOp> = objectOf<SharedDocOp>({
  opId: sharedDocUuidCodec,
  epoch: sharedDocUuidCodec,
  baseRevision: sharedDocNonNegInt(Number.MAX_SAFE_INTEGER),
  context: sharedDocContextCodec,
  from: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  to: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  insert: codec<string>(
    `an insertion of at most ${SHARED_DOC_INSERT_MAX} characters`,
    (v) => typeof v === "string" && v.length <= SHARED_DOC_INSERT_MAX && !v.includes("\0"),
  ),
  undoGroup: optional(sharedDocUndoGroupCodec),
});
export const sharedDocCursorCodec: ArgCodec<SharedDocCursor> = objectOf<SharedDocCursor>({
  author: sharedDocAuthorCodec,
  anchor: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  head: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  hidePresence: bool(),
});
export const sharedDocSyncCursorCodec: ArgCodec<DocSyncCursor> = objectOf<DocSyncCursor>({
  sinceRevision: sharedDocNonNegInt(Number.MAX_SAFE_INTEGER),
  cursor: optional(nullable(sharedDocCursorCodec)),
});
export const sharedDocSendSelectionCodec: ArgCodec<SharedDocSendSelection> = objectOf<SharedDocSendSelection>({
  docId: sharedDocIdCodec,
  epoch: sharedDocUuidCodec,
  revision: sharedDocNonNegInt(Number.MAX_SAFE_INTEGER),
  hash: sharedDocHashCodec,
  from: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  to: sharedDocNonNegInt(SHARED_DOC_TEXT_MAX),
  quoteHash: sharedDocHashCodec,
  note: optional(codec<string>(`a note of at most ${SHARED_DOC_NOTE_MAX} characters`, (v) => typeof v === "string" && v.length <= SHARED_DOC_NOTE_MAX)),
});
const sharedDocCreateCodec = objectOf<Extract<SharedDocEdit, { kind: "create" }>>({
  kind: lit("create"),
  tabId: optional(shortStr(200)),
  epoch: sharedDocUuidCodec,
  title: sharedDocTitleCodec,
  text: sharedDocTextCodec,
});
const sharedDocRenameCodec = objectOf<Extract<SharedDocEdit, { kind: "rename" }>>({
  kind: lit("rename"),
  docId: sharedDocIdCodec,
  title: sharedDocTitleCodec,
});
const sharedDocGrantCodec = objectOf<Extract<SharedDocEdit, { kind: "grant" }>>({
  kind: lit("grant"),
  docId: sharedDocIdCodec,
  principal: oneOf("guest", "person"),
  principalId: codec<string>("a bounded principal id", (v) => typeof v === "string" && v.length > 0 && v.length <= 128),
  access: oneOf("read", "edit"),
});
const sharedDocRevokeCodec = objectOf<Extract<SharedDocEdit, { kind: "revoke" }>>({
  kind: lit("revoke"),
  docId: sharedDocIdCodec,
  principal: oneOf("guest", "person"),
  principalId: codec<string>("a bounded principal id", (v) => typeof v === "string" && v.length > 0 && v.length <= 128),
});
const sharedDocDeleteCodec = objectOf<Extract<SharedDocEdit, { kind: "delete" }>>({
  kind: lit("delete"),
  docId: sharedDocIdCodec,
});
export const sharedDocEditCodec: ArgCodec<SharedDocEdit> = {
  expected: "a shared document owner edit",
  decode(value, path) {
    if (!isPlainRecord(value)) fail(path, this.expected);
    switch (value.kind) {
      case "create": return sharedDocCreateCodec.decode(value, path);
      case "rename": return sharedDocRenameCodec.decode(value, path);
      case "grant": return sharedDocGrantCodec.decode(value, path);
      case "revoke": return sharedDocRevokeCodec.decode(value, path);
      case "delete": return sharedDocDeleteCodec.decode(value, path);
      default: return fail(`${path}.kind`, '"create" | "rename" | "grant" | "revoke" | "delete"');
    }
  },
};

export const sharedArtifactIdCodec: ArgCodec<string> = codec<string>(
  "an opaque shared artifact id",
  (v) => isSharedArtifactId(v),
);
export const sharedArtifactUuidCodec: ArgCodec<string> = codec<string>(
  "a UUID",
  (v) => isSharedArtifactUuid(v),
);
const sharedArtifactAccessCodec = oneOf("view", "interact");
const sharedArtifactPrincipalCodec = oneOf("guest", "person");
const sharedArtifactPrincipalIdCodec = codec<string>(
  "a bounded principal id",
  (v) => typeof v === "string" && v.length > 0 && v.length <= 128,
);
const sharedArtifactNonNegIntCodec = codec<number>(
  "a non-negative safe integer",
  (v) => Number.isSafeInteger(v) && (v as number) >= 0,
);
export const sharedArtifactSyncCursorCodec: ArgCodec<SharedArtifactSyncCursor> =
  objectOf<SharedArtifactSyncCursor>({
    epoch: sharedArtifactUuidCodec,
    stateRevision: sharedArtifactNonNegIntCodec,
    dataSnapshotId: sharedArtifactUuidCodec,
  });
const sharedArtifactBaseRecordCodec: ArgCodec<Record<string, SharedArtifactBaseEntry>> = {
  expected: "a record of shared artifact base entries",
  decode(value, path) {
    if (!isPlainRecord(value)) fail(path, this.expected);
    const keys = Object.keys(value);
    if (keys.length > SHARED_ARTIFACT_MAX_PATCH_KEYS) {
      fail(path, `at most ${SHARED_ARTIFACT_MAX_PATCH_KEYS} base entries`);
    }
    const out: Record<string, SharedArtifactBaseEntry> = {};
    for (const key of keys) {
      try {
        assertArtifactKey(key);
      } catch {
        fail(`${path}.${key}`, "a valid artifact key");
      }
      const raw = value[key];
      if (!isPlainRecord(raw)) fail(`${path}.${key}`, "a base entry object");
      exactKeys(raw, ["present", "value"], `${path}.${key}`);
      if (typeof raw.present !== "boolean") {
        fail(`${path}.${key}.present`, "a boolean");
      }
      if (raw.present) {
        if (!Object.prototype.hasOwnProperty.call(raw, "value")) {
          fail(`${path}.${key}.value`, "a JSON value when present is true");
        }
        out[key] = { present: true, value: raw.value as SharedArtifactBaseEntry["value"] };
      } else {
        if (raw.value !== undefined) {
          fail(`${path}.${key}.value`, "omitted when present is false");
        }
        out[key] = { present: false };
      }
    }
    return out;
  },
};
const sharedArtifactPatchOpBaseCodec = objectOf<SharedArtifactPatchOp>({
  opId: sharedArtifactUuidCodec,
  epoch: sharedArtifactUuidCodec,
  baseCodeRevisionId: sharedArtifactUuidCodec,
  baseDataSnapshotId: sharedArtifactUuidCodec,
  baseStateRevision: sharedArtifactNonNegIntCodec,
  set: artifactJsonObjectCodec,
  remove: arrayOf(artifactKeyCodec),
  base: sharedArtifactBaseRecordCodec,
});
export const sharedArtifactPatchOpCodec: ArgCodec<SharedArtifactPatchOp> = {
  expected: "a valid SharedArtifactPatchOp",
  decode(value, path) {
    const decoded = sharedArtifactPatchOpBaseCodec.decode(value, path);
    const err = validateSharedArtifactPatchOp(decoded);
    if (err !== null) fail(path, err);
    return decoded;
  },
};
const sharedArtifactInitialGrantCodec = objectOf<{
  principal: "guest" | "person";
  principalId: string;
  access: "view" | "interact";
}>({
  principal: sharedArtifactPrincipalCodec,
  principalId: sharedArtifactPrincipalIdCodec,
  access: sharedArtifactAccessCodec,
});
const sharedArtifactPublishCodec = objectOf<Extract<SharedArtifactOwnerEdit, { kind: "publish" }>>({
  kind: lit("publish"),
  tabId: shortStr(200),
  artifactId: sharedArtifactUuidCodec,
  expectedCodeRevisionId: sharedArtifactUuidCodec,
  expectedDataSnapshotId: sharedArtifactUuidCodec,
  approvedDatasetIds: arrayOf(artifactKeyCodec),
  initialGrants: arrayOf(sharedArtifactInitialGrantCodec),
});
const sharedArtifactUpdatePublicationCodec = objectOf<
  Extract<SharedArtifactOwnerEdit, { kind: "updatePublication" }>
>({
  kind: lit("updatePublication"),
  shareArtifactId: sharedArtifactIdCodec,
  expectedCodeRevisionId: sharedArtifactUuidCodec,
  expectedDataSnapshotId: sharedArtifactUuidCodec,
  approvedDatasetIds: arrayOf(artifactKeyCodec),
});
const sharedArtifactGrantCodec = objectOf<Extract<SharedArtifactOwnerEdit, { kind: "grant" }>>({
  kind: lit("grant"),
  shareArtifactId: sharedArtifactIdCodec,
  principal: sharedArtifactPrincipalCodec,
  principalId: sharedArtifactPrincipalIdCodec,
  access: sharedArtifactAccessCodec,
});
const sharedArtifactRevokeCodec = objectOf<Extract<SharedArtifactOwnerEdit, { kind: "revoke" }>>({
  kind: lit("revoke"),
  shareArtifactId: sharedArtifactIdCodec,
  principal: sharedArtifactPrincipalCodec,
  principalId: sharedArtifactPrincipalIdCodec,
});
const sharedArtifactUnpublishCodec = objectOf<Extract<SharedArtifactOwnerEdit, { kind: "unpublish" }>>({
  kind: lit("unpublish"),
  shareArtifactId: sharedArtifactIdCodec,
});
export const sharedArtifactOwnerEditCodec: ArgCodec<SharedArtifactOwnerEdit> = {
  expected: "a shared artifact owner edit",
  decode(value, path) {
    if (!isPlainRecord(value)) fail(path, this.expected);
    switch (value.kind) {
      case "publish": return sharedArtifactPublishCodec.decode(value, path);
      case "updatePublication": return sharedArtifactUpdatePublicationCodec.decode(value, path);
      case "grant": return sharedArtifactGrantCodec.decode(value, path);
      case "revoke": return sharedArtifactRevokeCodec.decode(value, path);
      case "unpublish": return sharedArtifactUnpublishCodec.decode(value, path);
      default:
        return fail(
          `${path}.kind`,
          '"publish" | "updatePublication" | "grant" | "revoke" | "unpublish"',
        );
    }
  },
};

// ── Shared sketches (ADR-0117) ────────────────────────────────────────────
const coordinateCodec = codec<number>(
  `a coordinate from 0 to ${SKETCH_MAX_SIDE}`,
  (v) => typeof v === "number" && v >= 0 && v <= SKETCH_MAX_SIDE,
);
const markIdCodec = codec<string>("a mark or edit id", (v) => typeof v === "string" && /^[\w-]{1,64}$/.test(v));
export const wholeNumberCodec = codec<number>("a whole number", (v) => Number.isSafeInteger(v) && (v as number) >= 0);

/** x and y pairs. An unfinished stroke can send an empty part. */
function penPointsCodec(min: 0 | 2): ArgCodec<readonly number[]> {
  return codec(`${min} to ${SHARED_SKETCH_MAX_POINTS} coordinates in pairs`, (v) => {
    if (!Array.isArray(v) || v.length < min || v.length > SHARED_SKETCH_MAX_POINTS || v.length % 2 !== 0) return false;
    return v.every((n) => typeof n === "number" && n >= 0 && n <= SKETCH_MAX_SIDE);
  });
}

/** An array of `min` to `max` entries, checked before each entry is. */
function shortArrayOf<T>(inner: ArgCodec<T>, min: number, max: number): ArgCodec<readonly T[]> {
  const entries = arrayOf(inner);
  const expected = `${min} to ${max} entries`;
  return {
    expected,
    decode(value, path) {
      if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, expected);
      return entries.decode(value, path);
    },
  };
}

/** Picks the codec for `value[tag]`. */
function byTag<T>(tag: "kind" | "type", variants: Readonly<Record<string, ArgCodec<T>>>): ArgCodec<T> {
  const expected = `an object whose ${tag} is ${Object.keys(variants).join(", ")}`;
  return {
    expected,
    decode(value, path) {
      const name = isPlainRecord(value) ? value[tag] : undefined;
      if (typeof name !== "string" || !Object.hasOwn(variants, name)) fail(path, expected);
      return variants[name]!.decode(value, path);
    },
  };
}

const markStyle = { color: oneOf(...SKETCH_COLORS), width: oneOf(...SKETCH_WIDTHS) };
const arrowShape = { kind: lit("arrow"), x1: coordinateCodec, y1: coordinateCodec, x2: coordinateCodec, y2: coordinateCodec };
const boxShape = { kind: lit("box"), x: coordinateCodec, y: coordinateCodec, w: coordinateCodec, h: coordinateCodec };
const itemHead = { id: markIdCodec, z: wholeNumberCodec, ...markStyle };

export const sketchItemCodec: ArgCodec<SketchItem> = byTag<SketchItem>("kind", {
  pen: objectOf({ ...itemHead, kind: lit("pen"), points: penPointsCodec(2) }),
  arrow: objectOf({ ...itemHead, ...arrowShape }),
  box: objectOf({ ...itemHead, ...boxShape }),
  text: objectOf({
    ...itemHead,
    kind: lit("text"),
    x: coordinateCodec,
    y: coordinateCodec,
    text: codec<string>(
      `1 to ${SHARED_SKETCH_MAX_TEXT} characters`,
      (v) => typeof v === "string" && v !== "" && v.length <= SHARED_SKETCH_MAX_TEXT,
    ),
  }),
});
const sketchItemsCodec = shortArrayOf(sketchItemCodec, 0, SHARED_SKETCH_MAX_MARKS);

export const sketchSizeCodec: ArgCodec<Pick<SketchDoc, "width" | "height">> = {
  expected: "a size a canvas can hold",
  decode(value, path) {
    const size = objectOf({ width: wholeNumberCodec, height: wholeNumberCodec }).decode(value, path);
    const fitted = fitSketchSize(size.width, size.height);
    if (size.width === 0 || size.height === 0 || fitted.width !== size.width || fitted.height !== size.height) {
      fail(path, this.expected);
    }
    return size;
  },
};
export const sketchDocCodec: ArgCodec<SketchDoc> = objectOf<SketchDoc>({
  width: wholeNumberCodec,
  height: wholeNumberCodec,
  items: sketchItemsCodec,
});

export const sharedSketchIdCodec = codec<SharedSketchId>("a shared sketch id", isSharedSketchId);
export const sharedSketchTitleCodec = codec<string>(
  "a shared sketch title (1-80 characters, no control characters)",
  isSharedSketchTitle,
);
export const sharedSketchBaseCodec: ArgCodec<ImageAttachment> = objectOf<ImageAttachment>({
  type: lit("image"),
  mimeType: oneOf("image/png", "image/jpeg", "image/webp", "image/gif"),
  data: codec<string>(
    "base64 image data of at most 5 MB",
    (v) => typeof v === "string" && v.length <= Math.ceil(SHARED_SKETCH_BASE_MAX_BYTES / 3) * 4,
  ),
});
export const sharedSketchEditCodec: ArgCodec<SharedSketchEdit> = objectOf<SharedSketchEdit>({
  opId: markIdCodec,
  op: byTag<SketchOp>("type", {
    add: objectOf({ type: lit("add"), items: shortArrayOf(sketchItemCodec, 1, SHARED_SKETCH_MAX_MARKS) }),
    remove: objectOf({ type: lit("remove"), ids: shortArrayOf(markIdCodec, 1, SHARED_SKETCH_MAX_MARKS) }),
  }),
});

const liveHead = { id: markIdCodec, ...markStyle };
export const sharedSketchLiveCodec: ArgCodec<SharedSketchLive> = objectOf<SharedSketchLive>({
  x: coordinateCodec,
  y: coordinateCodec,
  mark: nullable(
    byTag<SharedSketchLiveMark>("kind", {
      pen: objectOf({ ...liveHead, kind: lit("pen"), from: wholeNumberCodec, points: penPointsCodec(0) }),
      arrow: objectOf({ ...liveHead, ...arrowShape }),
      box: objectOf({ ...liveHead, ...boxShape }),
    }),
  ),
});

// ── Solo sketches (You + agent) ───────────────────────────────────────────
const rotationCodec = codec<number>(
  "a rotation in degrees [0, 360)",
  (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 360,
);
const textSizeCodec = codec<number>(
  `a text size from ${SKETCH_TEXT_SIZE_MIN} to ${SKETCH_TEXT_SIZE_MAX}`,
  (v) => typeof v === "number" && Number.isFinite(v) && v >= SKETCH_TEXT_SIZE_MIN && v <= SKETCH_TEXT_SIZE_MAX,
);

export const soloSketchItemCodec: ArgCodec<SketchItem> = byTag<SketchItem>("kind", {
  pen: objectOf({ ...itemHead, kind: lit("pen"), points: penPointsCodec(2) }),
  arrow: objectOf({ ...itemHead, ...arrowShape, heads: optional(oneOf(...SKETCH_ARROW_HEADS)) }),
  box: objectOf({
    ...itemHead,
    ...boxShape,
    shape: optional(oneOf(...SKETCH_BOX_SHAPES)),
    fill: optional(oneOf(...SKETCH_FILLS)),
    rotation: optional(rotationCodec),
  }),
  text: objectOf({
    ...itemHead,
    kind: lit("text"),
    x: coordinateCodec,
    y: coordinateCodec,
    text: codec<string>(
      `1 to ${SOLO_SKETCH_MAX_TEXT} characters`,
      (v) => typeof v === "string" && v !== "" && v.length <= SOLO_SKETCH_MAX_TEXT,
    ),
    size: optional(textSizeCodec),
    rotation: optional(rotationCodec),
  }),
});
const soloSketchItemsCodec = shortArrayOf(soloSketchItemCodec, 0, SOLO_SKETCH_MAX_MARKS);

export const soloSketchDocCodec: ArgCodec<SketchDoc> = {
  expected: "a solo sketch document",
  decode(value, path) {
    const doc = objectOf<SketchDoc>({
      width: wholeNumberCodec,
      height: wholeNumberCodec,
      items: soloSketchItemsCodec,
    }).decode(value, path);
    const fitted = fitSketchSize(doc.width, doc.height);
    if (doc.width === 0 || doc.height === 0 || fitted.width !== doc.width || fitted.height !== doc.height) {
      fail(path, "a solo sketch document with valid dimensions");
    }
    return doc;
  },
};

export const soloSketchIdCodec = codec<SoloSketchId>("a solo sketch id", isSoloSketchId);
export const soloSketchAccessLevelCodec: ArgCodec<SoloSketchAccessLevel> = oneOf("off", "view", "edit");

export const soloSketchOwnerEditCodec: ArgCodec<SoloSketchOwnerEdit> = objectOf<SoloSketchOwnerEdit>({
  epoch: codec<string>("a non-empty epoch", (v) => typeof v === "string" && v.length > 0),
  opId: markIdCodec,
  op: byTag<SoloSketchOwnerOp>("type", {
    add: objectOf({ type: lit("add"), items: shortArrayOf(soloSketchItemCodec, 1, SOLO_SKETCH_MAX_MARKS) }),
    remove: objectOf({ type: lit("remove"), items: shortArrayOf(soloSketchItemCodec, 1, SOLO_SKETCH_MAX_MARKS) }),
    undo: objectOf({ type: lit("undo") }),
    redo: objectOf({ type: lit("redo") }),
  }),
});

export const guestUploadRequestCodec: ArgCodec<GuestUploadRequest> = {
  expected: "a GuestUploadRequest object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a GuestUploadRequest object");
    exactKeys(value, ["kind", "name", "mimeType", "dataBase64"], path);
    if (value.kind !== "image" && value.kind !== "file") {
      return fail(`${path}.kind`, '"image" or "file"');
    }
    if (typeof value.name !== "string" || value.name.length === 0 || value.name.length > 256) {
      return fail(`${path}.name`, "a non-empty filename string (<= 256 chars)");
    }
    if (typeof value.mimeType !== "string" || value.mimeType.length > 128) {
      return fail(`${path}.mimeType`, "a MIME type string (<= 128 chars)");
    }
    if (typeof value.dataBase64 !== "string" || value.dataBase64.length === 0) {
      return fail(`${path}.dataBase64`, "a non-empty base64 string");
    }
    return {
      kind: value.kind,
      name: value.name,
      mimeType: value.mimeType,
      dataBase64: value.dataBase64,
    };
  },
};

export const shareProjectLaunchPolicyCodec: ArgCodec<ShareProjectLaunchPolicy> = {
  expected: "a ShareProjectLaunchPolicy object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ShareProjectLaunchPolicy object");
    exactKeys(value, ["model", "workspace", "maxCostUsd", "maxConcurrentSessions"], path);
    let model: string | null = null;
    if (value.model !== null && value.model !== undefined) {
      if (typeof value.model !== "string") {
        return fail(`${path}.model`, "string or null");
      }
      const trimmed = value.model.trim();
      if (trimmed.length > 0) {
        let hasControl = false;
        for (let i = 0; i < trimmed.length; i++) {
          const code = trimmed.charCodeAt(i);
          if (code < 0x20 || code === 0x7f) {
            hasControl = true;
            break;
          }
        }
        if (trimmed.length > 256 || hasControl || !trimmed.includes("/")) {
          return fail(`${path}.model`, 'null or a valid "provider/id" model selector');
        }
        model = trimmed;
      }
    }
    if (
      value.workspace !== "inherit" &&
      value.workspace !== "worktree" &&
      value.workspace !== "checkout"
    ) {
      return fail(`${path}.workspace`, '"inherit" | "worktree" | "checkout"');
    }
    let maxCostUsd: number | null = null;
    if (value.maxCostUsd !== null && value.maxCostUsd !== undefined) {
      if (
        typeof value.maxCostUsd !== "number" ||
        !Number.isFinite(value.maxCostUsd) ||
        value.maxCostUsd <= 0 ||
        value.maxCostUsd > MAX_SHARE_LAUNCH_COST_USD
      ) {
        return fail(`${path}.maxCostUsd`, `null or a finite number in (0, ${MAX_SHARE_LAUNCH_COST_USD}]`);
      }
      maxCostUsd = value.maxCostUsd;
    }
    let maxConcurrentSessions: number | null = null;
    if (value.maxConcurrentSessions !== null && value.maxConcurrentSessions !== undefined) {
      if (
        typeof value.maxConcurrentSessions !== "number" ||
        !Number.isInteger(value.maxConcurrentSessions) ||
        value.maxConcurrentSessions < 1 ||
        value.maxConcurrentSessions > MAX_SHARE_LAUNCH_CONCURRENT
      ) {
        return fail(
          `${path}.maxConcurrentSessions`,
          `null or an integer in [1, ${MAX_SHARE_LAUNCH_CONCURRENT}]`,
        );
      }
      maxConcurrentSessions = value.maxConcurrentSessions;
    }
    return {
      model,
      workspace: value.workspace,
      maxCostUsd,
      maxConcurrentSessions,
    };
  },
};

export const managedShareRelayConfigureInputCodec: ArgCodec<ManagedShareRelayConfigureInput> = {
  expected: "a ManagedShareRelayConfigureInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ManagedShareRelayConfigureInput object");
    exactKeys(value, ["url", "routingMode", "subdomain", "token", "sessionOnlyToken"], path);
    if (typeof value.url !== "string" || value.url.length > 512) {
      return fail(`${path}.url`, "a string (<= 512 chars)");
    }
    if (value.routingMode !== "single-host" && value.routingMode !== "subdomain") {
      return fail(`${path}.routingMode`, '"single-host" | "subdomain"');
    }
    const out: ManagedShareRelayConfigureInput = {
      url: value.url,
      routingMode: value.routingMode as ManagedShareRelayRoutingMode,
    };
    if (value.subdomain !== undefined) {
      if (typeof value.subdomain !== "string" || value.subdomain.length > 64) {
        return fail(`${path}.subdomain`, "a string (<= 64 chars)");
      }
      out.subdomain = value.subdomain;
    }
    if (value.token !== undefined) {
      if (typeof value.token !== "string" || value.token.length > 512) {
        return fail(`${path}.token`, "a string (<= 512 chars)");
      }
      out.token = value.token;
    }
    if (value.sessionOnlyToken !== undefined) {
      if (typeof value.sessionOnlyToken !== "boolean") {
        return fail(`${path}.sessionOnlyToken`, "a boolean");
      }
      out.sessionOnlyToken = value.sessionOnlyToken;
    }
    return out;
  },
};

export const managedShareStartInputCodec: ArgCodec<ManagedShareStartInput> = {
  expected: "a ManagedShareStartInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ManagedShareStartInput object");
    exactKeys(value, ["provider", "disclosureAccepted", "allowBinaryDownload"], path);
    if (
      value.provider !== "relay" &&
      value.provider !== "cloudflared" &&
      value.provider !== "cloudflared-named"
    ) {
      return fail(`${path}.provider`, '"relay" | "cloudflared" | "cloudflared-named"');
    }
    if (value.disclosureAccepted !== true) {
      return fail(`${path}.disclosureAccepted`, "true");
    }
    const out: ManagedShareStartInput = {
      provider: value.provider as ManagedShareProviderKind,
      disclosureAccepted: true,
    };
    if (value.allowBinaryDownload !== undefined) {
      if (typeof value.allowBinaryDownload !== "boolean") {
        return fail(`${path}.allowBinaryDownload`, "a boolean");
      }
      out.allowBinaryDownload = value.allowBinaryDownload;
    }
    return out;
  },
};

export const managedShareCloudflaredNamedConfigureInputCodec: ArgCodec<ManagedShareCloudflaredNamedConfigureInput> =
  {
    expected: "a ManagedShareCloudflaredNamedConfigureInput object",
    decode(value, path) {
      if (!isObject(value)) {
        return fail(path, "a ManagedShareCloudflaredNamedConfigureInput object");
      }
      exactKeys(value, ["hostname", "overwriteDns", "sessionOnlySecrets"], path);
      if (typeof value.hostname !== "string" || value.hostname.length > 255) {
        return fail(`${path}.hostname`, "a string (<= 255 chars)");
      }
      const out: ManagedShareCloudflaredNamedConfigureInput = {
        hostname: value.hostname,
      };
      if (value.overwriteDns !== undefined) {
        if (typeof value.overwriteDns !== "boolean") {
          return fail(`${path}.overwriteDns`, "a boolean");
        }
        out.overwriteDns = value.overwriteDns;
      }
      if (value.sessionOnlySecrets !== undefined) {
        if (typeof value.sessionOnlySecrets !== "boolean") {
          return fail(`${path}.sessionOnlySecrets`, "a boolean");
        }
        out.sessionOnlySecrets = value.sessionOnlySecrets;
      }
      return out;
    },
  };

export const managedShareCloudflaredLoginInputCodec: ArgCodec<ManagedShareCloudflaredLoginInput> = {
  expected: "a ManagedShareCloudflaredLoginInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ManagedShareCloudflaredLoginInput object");
    exactKeys(value, ["allowBinaryDownload", "sessionOnlySecrets"], path);
    const out: ManagedShareCloudflaredLoginInput = {};
    if (value.allowBinaryDownload !== undefined) {
      if (typeof value.allowBinaryDownload !== "boolean") {
        return fail(`${path}.allowBinaryDownload`, "a boolean");
      }
      out.allowBinaryDownload = value.allowBinaryDownload;
    }
    if (value.sessionOnlySecrets !== undefined) {
      if (typeof value.sessionOnlySecrets !== "boolean") {
        return fail(`${path}.sessionOnlySecrets`, "a boolean");
      }
      out.sessionOnlySecrets = value.sessionOnlySecrets;
    }
    return out;
  },
};

export const managedShareCloudflaredDisconnectInputCodec: ArgCodec<ManagedShareCloudflaredDisconnectInput> =
  {
    expected: "a ManagedShareCloudflaredDisconnectInput object",
    decode(value, path) {
      if (!isObject(value)) return fail(path, "a ManagedShareCloudflaredDisconnectInput object");
      exactKeys(value, ["scope"], path);
      if (value.scope !== "tunnel" && value.scope !== "account") {
        return fail(`${path}.scope`, '"tunnel" | "account"');
      }
      return { scope: value.scope };
    },
  };

export const nativeShareCreateOptionsCodec: ArgCodec<NativeShareCreateOptions> = {
  expected: "a NativeShareCreateOptions object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a NativeShareCreateOptions object");
    exactKeys(
      value,
      [
        "label",
        "guestDisplayName",
        "maxUses",
        "allowStartSession",
        "allowResumeSession",
        "launchPolicy",
      ],
      path,
    );
    const out: NativeShareCreateOptions = {};
    if (value.label !== undefined) {
      const parsedLabel = parseShareLabel(value.label);
      if (parsedLabel === null) {
        return fail(`${path}.label`, "a share label (<= 64 chars, no control chars)");
      }
      out.label = parsedLabel;
    }
    if (value.guestDisplayName !== undefined) {
      const parsedGuestDisplayName = parseGuestDisplayName(value.guestDisplayName);
      if (parsedGuestDisplayName === null) {
        return fail(
          `${path}.guestDisplayName`,
          "a guest display name (1-48 chars, no control chars)",
        );
      }
      out.guestDisplayName = parsedGuestDisplayName;
    }
    if (value.maxUses !== undefined) {
      const parsedMaxUses = parseShareMaxUses(value.maxUses);
      if (parsedMaxUses === "invalid") {
        return fail(`${path}.maxUses`, "null or an integer between 1 and 1000");
      }
      out.maxUses = parsedMaxUses;
    }
    if (value.allowStartSession !== undefined) {
      if (typeof value.allowStartSession !== "boolean") {
        return fail(`${path}.allowStartSession`, "a boolean");
      }
      out.allowStartSession = value.allowStartSession;
    }
    if (value.allowResumeSession !== undefined) {
      if (typeof value.allowResumeSession !== "boolean") {
        return fail(`${path}.allowResumeSession`, "a boolean");
      }
      out.allowResumeSession = value.allowResumeSession;
    }
    if (value.launchPolicy !== undefined) {
      out.launchPolicy = shareProjectLaunchPolicyCodec.decode(
        value.launchPolicy,
        `${path}.launchPolicy`,
      );
    }
    return out;
  },
};

function decodeCapabilities(value: unknown, path: string): ShareCapability[] {
  if (!Array.isArray(value)) return fail(path, "an array of ShareCapability");
  const out: ShareCapability[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isShareCapability(item)) return fail(`${path}[${i}]`, "a valid ShareCapability");
    out.push(item);
  }
  return out;
}

function decodeProjectGrants(value: unknown, path: string): ShareProjectGrant[] {
  if (!Array.isArray(value)) return fail(path, "an array of ShareProjectGrant");
  return value.map((item, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(item)) return fail(p, "a ShareProjectGrant object");
    exactKeys(
      item,
      ["grantId", "projectCwd", "instanceId", "projectName", "capabilities", "launchPolicy"],
      p,
    );
    if (typeof item.grantId !== "string") return fail(`${p}.grantId`, "a string");
    if (typeof item.projectCwd !== "string" || item.projectCwd.length === 0) {
      return fail(`${p}.projectCwd`, "a non-empty string");
    }
    if (item.instanceId !== null && typeof item.instanceId !== "string") {
      return fail(`${p}.instanceId`, "string or null");
    }
    if (item.projectName !== undefined && typeof item.projectName !== "string") {
      return fail(`${p}.projectName`, "a string");
    }
    return {
      grantId: item.grantId,
      projectCwd: item.projectCwd,
      instanceId: item.instanceId,
      ...(item.projectName !== undefined ? { projectName: item.projectName } : {}),
      capabilities: decodeCapabilities(item.capabilities, `${p}.capabilities`),
      ...(item.launchPolicy !== undefined
        ? {
            launchPolicy: shareProjectLaunchPolicyCodec.decode(
              item.launchPolicy,
              `${p}.launchPolicy`,
            ),
          }
        : {}),
    };
  });
}

function decodeSessionGrants(value: unknown, path: string): ShareSessionGrant[] {
  if (!Array.isArray(value)) return fail(path, "an array of ShareSessionGrant");
  return value.map((item, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(item)) return fail(p, "a ShareSessionGrant object");
    exactKeys(item, ["grantId", "tabId", "capabilities"], p);
    if (typeof item.grantId !== "string") return fail(`${p}.grantId`, "a string");
    if (typeof item.tabId !== "string" || item.tabId.length === 0) {
      return fail(`${p}.tabId`, "a non-empty string");
    }
    return {
      grantId: item.grantId,
      tabId: item.tabId,
      capabilities: decodeCapabilities(item.capabilities, `${p}.capabilities`),
    };
  });
}

function decodeSessionRestrictions(value: unknown, path: string): ShareSessionRestrictionEntry[] {
  if (!Array.isArray(value)) return fail(path, "an array of ShareSessionRestrictionEntry");
  return value.map((item, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(item)) return fail(p, "a ShareSessionRestrictionEntry object");
    exactKeys(item, ["restrictionId", "tabId", "restriction"], p);
    if (typeof item.restrictionId !== "string") return fail(`${p}.restrictionId`, "a string");
    if (typeof item.tabId !== "string" || item.tabId.length === 0) {
      return fail(`${p}.tabId`, "a non-empty string");
    }
    if (!isObject(item.restriction)) return fail(`${p}.restriction`, "a ShareSessionRestriction");
    let restriction: ShareSessionRestriction;
    if (item.restriction.kind === "deny") {
      exactKeys(item.restriction, ["kind"], `${p}.restriction`);
      restriction = { kind: "deny" };
    } else if (item.restriction.kind === "cap") {
      exactKeys(item.restriction, ["kind", "maxCapabilities"], `${p}.restriction`);
      restriction = {
        kind: "cap",
        maxCapabilities: decodeCapabilities(
          item.restriction.maxCapabilities,
          `${p}.restriction.maxCapabilities`,
        ),
      };
    } else {
      return fail(`${p}.restriction.kind`, '"deny" | "cap"');
    }
    return {
      restrictionId: item.restrictionId,
      tabId: item.tabId,
      restriction,
    };
  });
}

function decodeRolePreset(value: unknown, path: string): ShareRolePreset {
  if (value === "viewer" || value === "collaborator" || value === "custom") return value;
  return fail(path, '"viewer" | "collaborator" | "custom"');
}

export const shareGrantsPatchCodec: ArgCodec<ShareGrantsPatch> = {
  expected: "a ShareGrantsPatch object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ShareGrantsPatch object");
    exactKeys(value, ["projectGrants", "sessionGrants", "sessionRestrictions"], path);
    return {
      projectGrants: decodeProjectGrants(value.projectGrants, `${path}.projectGrants`),
      sessionGrants: decodeSessionGrants(value.sessionGrants, `${path}.sessionGrants`),
      sessionRestrictions: decodeSessionRestrictions(
        value.sessionRestrictions,
        `${path}.sessionRestrictions`,
      ),
    };
  },
};

export const sharePersonCreateInputCodec: ArgCodec<SharePersonCreateInput> = {
  expected: "a SharePersonCreateInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a SharePersonCreateInput object");
    exactKeys(
      value,
      [
        "displayName",
        "note",
        "defaultPreset",
        "expiresAtMs",
        "groupIds",
        "projectGrants",
        "sessionGrants",
        "sessionRestrictions",
      ],
      path,
    );
    if (typeof value.displayName !== "string" || value.displayName.trim().length === 0) {
      return fail(`${path}.displayName`, "a non-empty string");
    }
    const out: SharePersonCreateInput = { displayName: value.displayName };
    if (value.note !== undefined) {
      if (typeof value.note !== "string") return fail(`${path}.note`, "a string");
      out.note = value.note;
    }
    if (value.defaultPreset !== undefined) {
      out.defaultPreset = decodeRolePreset(value.defaultPreset, `${path}.defaultPreset`);
    }
    if (value.expiresAtMs !== undefined) {
      if (
        value.expiresAtMs !== null &&
        (typeof value.expiresAtMs !== "number" || !Number.isFinite(value.expiresAtMs) || value.expiresAtMs <= 0)
      ) {
        return fail(`${path}.expiresAtMs`, "positive number or null");
      }
      out.expiresAtMs = value.expiresAtMs;
    }
    if (value.groupIds !== undefined) {
      if (!Array.isArray(value.groupIds) || !value.groupIds.every((g) => typeof g === "string")) {
        return fail(`${path}.groupIds`, "string[]");
      }
      out.groupIds = value.groupIds;
    }
    if (value.projectGrants !== undefined) {
      out.projectGrants = decodeProjectGrants(value.projectGrants, `${path}.projectGrants`);
    }
    if (value.sessionGrants !== undefined) {
      out.sessionGrants = decodeSessionGrants(value.sessionGrants, `${path}.sessionGrants`);
    }
    if (value.sessionRestrictions !== undefined) {
      out.sessionRestrictions = decodeSessionRestrictions(
        value.sessionRestrictions,
        `${path}.sessionRestrictions`,
      );
    }
    return out;
  },
};

export const sharePersonUpdateInputCodec: ArgCodec<SharePersonUpdateInput> = {
  expected: "a SharePersonUpdateInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a SharePersonUpdateInput object");
    exactKeys(value, ["displayName", "note", "defaultPreset", "expiresAtMs"], path);
    const out: SharePersonUpdateInput = {};
    if (value.displayName !== undefined) {
      if (typeof value.displayName !== "string" || value.displayName.trim().length === 0) {
        return fail(`${path}.displayName`, "a non-empty string");
      }
      out.displayName = value.displayName;
    }
    if (value.note !== undefined) {
      if (typeof value.note !== "string") return fail(`${path}.note`, "a string");
      out.note = value.note;
    }
    if (value.defaultPreset !== undefined) {
      out.defaultPreset = decodeRolePreset(value.defaultPreset, `${path}.defaultPreset`);
    }
    if (value.expiresAtMs !== undefined) {
      if (
        value.expiresAtMs !== null &&
        (typeof value.expiresAtMs !== "number" || !Number.isFinite(value.expiresAtMs) || value.expiresAtMs <= 0)
      ) {
        return fail(`${path}.expiresAtMs`, "positive number or null");
      }
      out.expiresAtMs = value.expiresAtMs;
    }
    return out;
  },
};

export const sharePersonIssueInviteOptionsCodec: ArgCodec<SharePersonIssueInviteOptions> = {
  expected: "a SharePersonIssueInviteOptions object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a SharePersonIssueInviteOptions object");
    exactKeys(value, ["ttlMs", "requireApproval"], path);
    const out: SharePersonIssueInviteOptions = {};
    if (value.ttlMs !== undefined) {
      if (typeof value.ttlMs !== "number" || !Number.isFinite(value.ttlMs) || value.ttlMs <= 0) {
        return fail(`${path}.ttlMs`, "a positive number");
      }
      out.ttlMs = value.ttlMs;
    }
    if (value.requireApproval !== undefined) {
      if (typeof value.requireApproval !== "boolean") {
        return fail(`${path}.requireApproval`, "a boolean");
      }
      out.requireApproval = value.requireApproval;
    }
    return out;
  },
};

export const shareGroupCreateInputCodec: ArgCodec<ShareGroupCreateInput> = {
  expected: "a ShareGroupCreateInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ShareGroupCreateInput object");
    exactKeys(
      value,
      ["name", "description", "memberPersonIds", "projectGrants", "sessionGrants", "sessionRestrictions"],
      path,
    );
    if (typeof value.name !== "string" || value.name.trim().length === 0) {
      return fail(`${path}.name`, "a non-empty string");
    }
    const out: ShareGroupCreateInput = { name: value.name };
    if (value.description !== undefined) {
      if (typeof value.description !== "string") return fail(`${path}.description`, "a string");
      out.description = value.description;
    }
    if (value.memberPersonIds !== undefined) {
      if (!Array.isArray(value.memberPersonIds) || !value.memberPersonIds.every((id) => typeof id === "string")) {
        return fail(`${path}.memberPersonIds`, "string[]");
      }
      out.memberPersonIds = value.memberPersonIds;
    }
    if (value.projectGrants !== undefined) {
      out.projectGrants = decodeProjectGrants(value.projectGrants, `${path}.projectGrants`);
    }
    if (value.sessionGrants !== undefined) {
      out.sessionGrants = decodeSessionGrants(value.sessionGrants, `${path}.sessionGrants`);
    }
    if (value.sessionRestrictions !== undefined) {
      out.sessionRestrictions = decodeSessionRestrictions(
        value.sessionRestrictions,
        `${path}.sessionRestrictions`,
      );
    }
    return out;
  },
};

export const shareGroupUpdateInputCodec: ArgCodec<ShareGroupUpdateInput> = {
  expected: "a ShareGroupUpdateInput object",
  decode(value, path) {
    if (!isObject(value)) return fail(path, "a ShareGroupUpdateInput object");
    exactKeys(value, ["name", "description"], path);
    const out: ShareGroupUpdateInput = {};
    if (value.name !== undefined) {
      if (typeof value.name !== "string" || value.name.trim().length === 0) {
        return fail(`${path}.name`, "a non-empty string");
      }
      out.name = value.name;
    }
    if (value.description !== undefined) {
      if (typeof value.description !== "string") return fail(`${path}.description`, "a string");
      out.description = value.description;
    }
    return out;
  },
};

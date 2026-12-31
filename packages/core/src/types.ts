// Pure types, zero runtime imports — the renderer imports these type-only via
// the @omp-ui/core/types subpath.
import type { BrowserPaneAgentState } from "./browser-pane";
import type { AgentFeatures } from "./agents/types";
import type { MediaPreviewKind, PreviewKind } from "./file-preview";
import type { DevicePaneState } from "./device-pane";
import type { RpcFrame } from "./rpc/codec";
import type { PlanStatus } from "./plan";
import type { GoalState } from "./goal";
import type { LoopState } from "./loop";
import type { VibeSnapshot } from "./vibe";
import type { AutoresearchSnapshot } from "./autoresearch";
import type { SubagentModelMap } from "./subagent-model";
import type { ProjectConfigMapRead, ProjectConfigRead, ProjectConfigValue } from "./project-config-writer";
import type { SkillOrigin } from "./omp-capability-keys";
import type { RegistrySettings } from "./registry";
import type { CouncilDocument } from "./council-config";
import type { SessionExperiment } from "./experiment-types";
import type { VaultAction } from "./vault-shared";
import type { FleetModelChoice, FleetPendingDispatch, FleetProvenance, FleetSpawnSpec, FleetTerminalRecord } from "./fleet";
import type { FleetEphemeralWorkspace } from "./fleet-workspace-types";
import type { FleetPeerView, FleetPendingReturnInvite } from "./fleet-peers";
import type { NativeShareGuestView } from "./native-share";
import type { SharePrincipalKind } from "./share-people";
import type { APPROVAL_MODES } from "./approval";
import type { HeldPrompt } from "./held-prompt";
import type { ScheduledPrompt } from "./scheduled-prompt";
import type { SessionRoutine } from "./routine";
import type { ProjectRequestPrompt } from "./project-request";
import type { HeldSecretSummary, SecretRequestPrompt } from "./secret-request";
import type { SpendTotals } from "./session-spend";
import type { ProjectMcpOverrides } from "./mcp-preferences";
export type { ProjectMcpOverrides, ProjectMcpPreference } from "./mcp-preferences";
import type { HostToolOverrides } from "./host-tool-preferences";
export type {
  GlobalHostToolSettings,
  HostToolGroup,
  HostToolOverrides,
  HostToolPreference,
  ResolvedHostToolPreferenceState,
} from "./host-tool-preferences";
import type {
  ResolvedSwarmRoleModel,
  SessionSwarmMembership,
  SwarmActivityEntry,
  SwarmCloseReason,
  SwarmDetail,
  SwarmEvent,
  SwarmMember,
  SwarmMemberState,
  SwarmMeta,
  SwarmPost,
  SwarmPostKind,
  SwarmPostsPage,
  SwarmRole,
  SwarmRoleModels,
  SwarmSpawnSpec,
  SwarmStartOptions,
  SwarmResumeOptions,
  SwarmStatus,
  SwarmSummary,
  SwarmRemoteCoordinator,
  SwarmWorkerToolCallPayload,
  SwarmWorkerToolReplyPayload,
  SwarmWorkspace,
} from "./swarm";
export type {
  ResolvedSwarmRoleModel,
  SessionSwarmMembership,
  SwarmActivityEntry,
  SwarmCloseReason,
  SwarmDetail,
  SwarmEvent,
  SwarmMember,
  SwarmMemberState,
  SwarmMeta,
  SwarmPost,
  SwarmPostKind,
  SwarmPostsPage,
  SwarmRole,
  SwarmRoleModels,
  SwarmSpawnSpec,
  SwarmStartOptions,
  SwarmResumeOptions,
  SwarmStatus,
  SwarmSummary,
  SwarmRemoteCoordinator,
  SwarmWorkerToolCallPayload,
  SwarmWorkerToolReplyPayload,
  SwarmWorkspace,
};
import type {
  PlanReviewPhase,
  PlanReviewSummary,
  StartLinkedPlanBuildRequest,
  StartLinkedPlanBuildResult,
  StartLinkedPlanBuildWorktreeMint,
} from "./plan-review";
export type {
  PlanReviewPhase,
  PlanReviewSummary,
  StartLinkedPlanBuildRequest,
  StartLinkedPlanBuildResult,
  StartLinkedPlanBuildWorktreeMint,
};
export type PlanReviewLoopMode = "off" | "manual" | "on";
export interface SessionPlanReviewMembership {
  linkId: string;
  role: "planner" | "builder";
  partnerTabId: string;
}
export type {
  CheckoutExperiments,
  ExperimentDetail,
  ExperimentProgress,
  ExperimentRecord,
  ExperimentRun,
  ExperimentSource,
  ProjectExperiments,
  RunLogResult,
  SessionExperiment,
} from "./experiment-types";
export type {
  AppPackageFormat,
  AppUpdateRestartResult,
  AppUpdateState,
  AppUpdateStatus,
  OmpUpdateInfo,
  OmpUpdateState,
  OmpUpdateStatus,
  UpdateFailure,
  UpdateTrain,
} from "./update-types";
export type { SkillOrigin } from "./omp-capability-keys";
import type { SessionMoveRef } from "./session-handoff";
export type { ProjectRequestPrompt } from "./project-request";
export type { HeldSecretSummary, SecretRequestPrompt, SecretRequestDecision } from "./secret-request";
export type SessionStatus =
  | "complete"
  | "interrupted"
  | "aborted"
  | "error"
  | "pending"
  | "unknown";

export type SessionMode = "pty" | "rpc-ui";
export type AgentMode = "plan" | "build";
export type WorkspacePolicy = "auto" | "worktree" | "checkout";

/** Result of host-serialized checkout reservation (`session:reserve-checkout`). */
export type CheckoutReservationResult =
  | { status: "claimed" }
  | { status: "occupied"; occupantTabId: string; occupantTitle: string };
export type FinishOutcome = "merge" | "keep";

/** Opt-in per-project setup applied when a fresh worktree is created. */
export interface ProjectWorktreeSetup {
  /** Repo-relative paths or globs of gitignored files to carry (e.g. [".env", ".env.local"]). */
  copyPaths: string[];
  /** "copy" (default) copies bytes; "symlink" creates links to projectCwd. */
  copyMode: "copy" | "symlink";
  /** Optional shell command run asynchronously in the new worktree. */
  postCreateCommand: string | null;
}

/** Live setup progress emitted over `worktree:setupState` for one tab. */
export interface WorktreeSetupState {
  phase: "files" | "command" | "done" | "failed";
  detail: string | null;
}
/** omp's `tools.approvalMode` tiers (issue #681, #950, ADR-0038): `always-ask`
 *  gates every non-read tool, `always-ask-cached` (Ask and remember, omp ≥ 18.12.3)
 *  also asks before file reads and can remember a file or folder, `write` gates
 *  exec tools, `yolo` gates nothing but restricted folders
 *  (`tools.restrictedFolders`, omp ≥ 18.13.1). */
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
/** omp's controllable serving tiers (issue #719): `priority` is what
 *  `set_fast_mode(true)` / `/fast on` names, `ultrafast` is the `/fast
 *  ultra` rail. Deliberately excludes Fireworks' provider-scoped tier —
 *  omp-ui never names that one. */
export type ServiceTier = "priority" | "ultrafast";
export type LiveState = "live" | "dormant" | "archived" | "missing";

/**
 * How the agent is asked to author plans for review: `html` writes the plan
 * AS a single self-contained HTML document (no markdown is written at all),
 * `md` writes the plan as a single markdown document. One artifact either
 * way — its extension is the format; there is never a companion file (see
 * core/plan.ts's PlanReviewRequest and ADR-0014). See core/plan-extension.ts.
 */
export type PlanFormat = "html" | "md";

/** Transcript column step (issue #391). */
export type TranscriptWidth = "comfortable" | "wide" | "full";
/** Native transcript presentation style (issue #1487). */
export type TranscriptStyle = "detailed" | "clean";
/** Chrome translucency step (issue #393). */
export type GlassChrome = "off" | "subtle" | "frosted";


/**
 * A pasted image, shaped exactly like omp's `ImageContent` (minus the
 * OpenAI-only `detail` hint). `data` is bare base64 — never a `data:` URL.
 * Lives here rather than in images.ts because the renderer imports this file
 * type-only and images.ts pulls in node:fs.
 */
export interface ImageAttachment {
  type: "image";
  data: string;
  mimeType: string;
}

/**
 * A PDF carried into a session as a scratch file on the session's machine
 * (ADR-0044). The rpc protocol has no document field, so the bytes are
 * materialized to a path on the owning instance and the prompt text names
 * that path for omp's `read` tool. Exactly one of `data`/`path` is set;
 * main enforces it.
 */
export interface DocumentAttachment {
  type: "document";
  /** File name for display and for the prompt block; sanitized to exclude < > and newlines. */
  name: string;
  mimeType: string;
  /** Bare base64 of the bytes; omitted when the file already exists at `path`. */
  data?: string;
  /** Absolute path on the owning instance; only used by rewind prefill. */
  path?: string;
}

export type ProjectOpenTarget = "vscode" | "files" | "terminal";

export interface ProjectOpenAvailability {
  vsCode: boolean;
  terminal: boolean;
}

/**
 * Whether a joined remote instance's checkouts can open in this computer's
 * VS Code over Remote-SSH (issue #995, ADR-0083). A ready target names the
 * ssh destination VS Code connects to: the join URL's host, and the member's
 * reported login user when it has one. `noVsCode`: this computer has no
 * `vscode:` handler. `noReport`: the member is not joined or sent no host
 * report. `badTarget`: its host or user falls outside the ssh-safe character
 * set. `sshClosed`: its port 22 did not answer this computer.
 */
export type RemoteVsCodeTarget =
  | { kind: "ready"; host: string; user: string | null }
  | {
      kind: "unavailable";
      reason: "noVsCode" | "noReport" | "badTarget" | "sshClosed";
      /** The member's join host, for the reason text; null when unknown. */
      address: string | null;
    };

export type KnowledgeHomeKind = "docs" | "vault" | "both";

export interface KnowledgeHome {
  home: KnowledgeHomeKind;
  vault?: string;
}

/**
 * A project's icon (issue #1000), painted in place of its monogram initials.
 * `detected` came from a favicon/app icon in the checkout (`file` is relative
 * to the project root) and is re-read at startup; `custom` is an image the
 * user picked; `none` is the user's explicit choice of initials, which also
 * stops detection. `dataUrl` is always a small `data:image/...` URL built by
 * the owning instance, so a remote project's icon rides its state as-is.
 */
export type ProjectIcon =
  | { source: "detected"; file: string; dataUrl: string }
  | { source: "custom"; dataUrl: string }
  | { source: "none" };

/** What Project settings asks the owning instance to do with a project's icon. */
export type ProjectIconRequest =
  | { kind: "detect" }
  | { kind: "none" }
  /** `data` is the picked file's bytes as bare base64. */
  | { kind: "custom"; data: string };

export interface ProjectRecord {
  path: string;
  name: string;
  addedAt: string;
  /** Main model most recently used in this project. */
  lastModel: string | null;
  /** Main-model thinking level most recently used in this project — a
   *  concrete level word or omp's `auto` selector; legacy registries without
   *  the field are normalized to null at parse time. */
  lastThinkingLevel: string | null;
  /** Advisor state most recently used in this project; null defers to omp
   *  config. Legacy registries without the field are normalized to null at
   *  parse time. */
  lastAdvisor: boolean | null;
  /** Advisor model most recently used, including its optional `:level` suffix. */
  lastAdvisorModel: string | null;
  /**
   * Pinned main model for new sessions, as omp's `provider/id` selector
   * (issue #257). Consumed only at spawn; null = no pin, the last-used memory
   * and omp's config decide as before. Legacy registries without the field
   * are normalized to null at parse time.
   */
  defaultModel: string | null;
  /**
   * Pinned advisor model for new sessions, as omp's `model[:level]` selector
   * (issue #257). Consumed only at spawn; null = defer to the last-used
   * advisor model, then omp config's `modelRoles.advisor`. A pin does not
   * force the advisor on — on/off keeps its own chain (issue #174). Legacy
   * registries without the field are normalized to null at parse time.
   */
  defaultAdvisorModel: string | null;
  /**
   * Browser clock (see CONTEXT.md): shows the date and time above this
   * project's browser panes and stamps it onto every pane screenshot — the
   * camera button, element picks, and agent Page.captureScreenshot results.
   * Legacy registries without the field are normalized to false at parse time.
   */
  browserClock: boolean;
  /**
   * This project's Council roster for /council (ADR-0088): null = unset, so
   * the global roster applies (then no members). Legacy registries without
   * the field are normalized to null at parse time, or seeded once from the
   * legacy `reviewRoster` key; a present value must pass the structural guard
   * or loads as null — the record always survives.
   */
  councilRoster: CouncilDocument | null;
  /** Machine-local knowledge preference; absent or malformed legacy values load as null. */
  knowledgeHome: KnowledgeHome | null;
  /**
   * Repository identity for the Unified project view (ADR-0063): the fleet
   * repository key (`host/owner/repo`, lowercased) of this project checkout's
   * git remote, resolved in main via `resolveRepositoryKey`. Two checkouts on
   * different machines with the same key are members of one sidebar node.
   * Null when the checkout has no git metadata or no web remote — a null key
   * NEVER merges across machines. Legacy registries without the field are
   * normalized to null at parse time; main backfills existing registries at
   * startup, so absence is transient.
   */
  repositoryKey: string | null;
  /**
   * The project's icon (issue #1000). null = automatic with nothing found:
   * the monogram shows initials and the next detection may fill it. Legacy
   * or malformed values load as null; the record always survives.
   */
  icon: ProjectIcon | null;
  /**
   * Per-project workspace policy override: null inherits the host's
   * `RegistrySettings.workspacePolicy` (default "auto"). Legacy or malformed
   * values normalize to null.
   */
  workspacePolicy?: WorkspacePolicy | null;
  /**
   * Last successful Finish worktree outcome for this project ("merge" | "keep");
   * null when unset. Legacy or malformed values normalize to null.
   */
  lastFinishOutcome?: FinishOutcome | null;
  /**
   * Opt-in per-project worktree setup (allowlisted gitignored files and/or
   * async post-create command). Legacy or malformed values normalize to null.
   */
  worktreeSetup?: ProjectWorktreeSetup | null;
  /**
   * Per-project default model overrides per /swarm agent role (`coordinator`,
   * `worker`, `verifier`). Null entries inherit `RegistrySettings.swarmModels`.
   * Null when unset or all roles are null; malformed values normalize to null.
   */
  swarmModels?: SwarmRoleModels | null;
  /** Per-project MCP server preference overrides (true = enabled, false = disabled; null when empty/unset). */
  mcpOverrides?: ProjectMcpOverrides | null;
  /** Per-project host-tool preference overrides (true = enabled, false = disabled; null when empty/unset). */
  hostToolOverrides?: HostToolOverrides | null;
}

/**
 * A worktree session's dedicated checkout (see CONTEXT.md "Worktree session").
 */
export interface SessionWorktree {
  /** Absolute path of the checkout under omp-ui's worktrees root. */
  path: string;
  /** The branch created for and checked out in this worktree. */
  branch: string;
  /**
   * What the branch was cut from: the spawn request's baseRef verbatim, or
   * the project checkout's branch at creation — its HEAD commit when the
   * checkout is detached. Null only on records predating this field.
   */
  base: string | null;
}

/** Default destination resolution from a recorded base (see resolveMergeDestination). */
export interface MergeDestination {
  destination: string | null;
  /** Why destination is null; null when set. */
  reason: "no-repo" | "base-gone" | "no-branch-match" | null;
}

/** git merge-tree prediction for destination ← branch. */
export type MergePreview =
  | { kind: "clean" }
  | { kind: "conflicts"; files: string[] }
  /** git < 2.38 (no --write-tree), or the probe itself failed. */
  | { kind: "unknown" };

/** Merge-back feasibility for one chosen destination (issues #272, #385, #387, #388). */
export interface MergeBackStatus {
  /** The destination this snapshot describes — echoed back verbatim. */
  destination: string;
  destinationExists: boolean;
  /** Where the destination is checked out: the project checkout, nowhere, or another worktree. */
  destinationCheckout: "project" | "none" | "other";
  /** The worktree session's branch still exists as a local branch. */
  branchExists: boolean;
  /** MERGE_HEAD present in the project checkout. Only blocks when destinationCheckout is "project". */
  mergeInProgress: boolean;
  /** Every commit of the branch is already in destination. */
  alreadyMerged: boolean;
  /** Commits on branch that destination lacks. */
  ahead: number;
  /** Commits on destination that branch lacks. */
  behind: number;
  /** User-owned uncommitted or untracked changes in the worktree checkout (the generated project `.omp` link excluded, issue #417); null when no path was given or it is unreadable. */
  worktreeDirty: boolean | null;
  /** Uncommitted paths in the destination's own checkout that the merge of the branch would be blocked on (issue #1050): exact paths the branch rewrites, plus file/directory collisions (`dir` against `dir/file`, either direction) and branch renames (both sides count). Covers staged edits, unstaged edits and untracked files; dirty work the branch never touches stays out. A prediction of the refusal classes this read can see, not a proof of every refusal git can raise — git's own guard is the authority. Sorted, [] when nothing overlaps. null when a merge would not run in the project checkout (destination held elsewhere or nowhere, or nothing left to merge) or the working tree could not be read — "unknown", never "clean". */
  destinationDirtyFiles: string[] | null;
  /** Destination vs its own upstream, from stored refs — the finish dialog's done-row push count.
   *  Null upstream when the destination has no configured/unresolvable upstream; null ahead
   *  when the count could not be read. Never a fetch (issue #414). */
  destinationUpstream: string | null;
  destinationAhead: number | null;
  preview: MergePreview;
}

/**
 * Outcome of pushing a branch to a remote (issue #414). Every git-state outcome
 * resolves with a kind; the channel never rejects on git state, so both the
 * branch chip and the finish dialog branch on `kind`.
 */
export type PushResult =
  /** Fast-forward pushed onto an existing upstream ref. */
  | { kind: "pushed"; remote: string; upstreamRef: string; commits: number }
  /** First push: created the branch on the remote and bound the upstream (`-u`). */
  | { kind: "published"; remote: string; upstreamRef: string; commits: number }
  /** The local branch holds nothing the upstream ref lacks; no network call was made. */
  | { kind: "up-to-date"; remote: string; upstreamRef: string }
  /** Git refused a non-fast-forward; `detail` carries git's stderr. */
  | { kind: "rejected"; remote: string | null; detail: string }
  /** Not a repo / branch gone / no remote / auth or transport failure. */
  | { kind: "failed"; detail: string };

/** Outcome of a merge-back (issue #272). */
export interface MergeBackResult {
  kind: "merged" | "already-merged" | "conflicts";
  destination: string;
  /** Commits folded into destination; 0 for already-merged. */
  commits: number;
  /** Conflicted paths when kind is "conflicts"; [] otherwise. */
  files: string[];
  /** "project" when a conflicted merge was left in the project checkout; null when it ran in a scratch worktree and was aborted, or when there were no conflicts. */
  conflictsLeftIn: "project" | null;
}

/** Outcome of a worktree-branch deletion attempt (issue #323). */
export interface WorktreeBranchRemoval {
  kind:
    | "removed"
    | "kept-requested"
    | "kept-unmerged"
    | "kept-no-destination"
    | "kept-refused"
    | "already-gone";
  /** git's message when kind is "kept-refused"; undefined otherwise. */
  detail?: string;
}

/** Outcome of merging a branch INTO the worktree checkout (issue #387). */
export interface WorktreeSyncResult {
  kind: "merged" | "up-to-date" | "conflicts";
  source: string;
  /** Conflicted paths left in the worktree when kind is "conflicts". */
  files: string[];
}

/**
 * One save omp's `bash.gitGuard` made on `refs/omp/discarded` before a git
 * command discarded tracked changes in a linked worktree (omp 18.14, issue
 * #973): a `git stash create` commit, so `git stash apply --index` restores it.
 */
export interface DiscardedChange {
  /** The full stash-shaped commit id. */
  commit: string;
  /** When omp saved it, in Unix milliseconds (the reflog entry's time). */
  savedAt: number;
  /** The command that discarded the changes, e.g. `git reset --hard`; "" when the reflog message is not omp's. */
  command: string;
  /** The branch the checkout held when the changes were saved. */
  branch: string;
  /** Tracked paths the save holds, relative to the repository root. */
  files: string[];
}

/** Outcome of re-applying a DiscardedChange into the worktree checkout (issue #973). */
export interface DiscardedApplyResult {
  kind: "applied" | "conflicts";
  /** False when git could not restore the staged/unstaged split and applied everything unstaged. */
  indexRestored: boolean;
  /** Conflicted paths left in the worktree when kind is "conflicts". */
  files: string[];
}

/** How releaseWorktree treats the branch (issues #386, #385). */
export interface WorktreeReleaseOptions {
  keepBranch: boolean;
  /** The destination the caller just merged into; an extra ancestry candidate. */
  mergedInto: string | null;
  /** The branch the project checkout is switched onto as the last step of the
   *  return, once the reclaim is done (#431). Absent or null leaves the project
   *  checkout on whatever branch it already holds. Optional: an older remote
   *  instance sends the two fields it knows (issue #416). */
  checkoutOnReturn?: string | null;
  /** Clean-only removal without `--force` or recursive `rm` fallback. When true,
   *  a kept checkout restores the session's worktree pointer instead of clearing it. */
  requireClean?: boolean;
}

/**
 * Outcome of returning a worktree session to its project checkout (issue
 * #334). The session always survives; these fields report what happened to
 * the checkout and the branch, which the chips turn into a notice.
 */
export interface WorktreeReleaseResult {
  /** The checkout the session left. */
  worktreePath: string;
  /** The branch the session ran on. */
  branch: string;
  /** The project checkout the session now runs in. */
  projectCwd: string;
  /** Why the checkout survived; null when it was removed. "gone" reports the
   *  checkout directory was already missing when finish reclaimed it (#1014). */
  checkoutKept: "shared" | "non-canonical" | "failed" | "gone" | null;
  /** What happened to the branch; "not-attempted" when the checkout stayed. */
  branchOutcome: WorktreeBranchRemoval["kind"] | "not-attempted";
  /** What the return did with the project checkout's branch (#431): "switched"
   *  when it moved onto the named branch, "failed" when git refused and the
   *  release still completed, "none" when no switch was asked for or the
   *  requested branch was the session's own. */
  checkoutSwitch:
    | { kind: "none" }
    | { kind: "switched"; branch: string }
    | { kind: "failed"; branch: string; error: string };
}

/** Saved provenance for a fresh implementation session created from an accepted plan. */
export interface PlanImplementationSource {
  /** Planning session tab that dispatched the implementation. */
  sourceTabId: string;
  /** Plan title captured at dispatch time. */
  planTitle: string;
  /** Canonical plan artifact, as a local:// URL. */
  planFilePath: string;
}

/** The session an Ask chat was started about (issue #895). */
export interface AskSource {
  tabId: string;
  sessionId: string;
}

/** One plan-handoff descendant in a delete preview (issue #309). */
export interface PlanHandoffDescendant {
  tabId: string;
  title: string;
  /** True when the descendant's omp process is currently running. */
  running: boolean;
  /**
   * True when the descendant runs in a worktree checkout; deleting it
   * force-removes that checkout and any uncommitted changes (ADR-0018).
   */
  worktree: boolean;
  /** True iff this descendant's worktree is unshared, clean, and 0 commits ahead of its base. */
  worktreeEmptyClean?: boolean;
}

/** The sessions that would be erased with a deleted session (issue #309). */
export interface DeleteSessionPreview {
  descendants: PlanHandoffDescendant[];
  /** True iff the session has an unshared worktree that is clean and 0 commits ahead of its base. */
  worktreeEmptyClean?: boolean;
}
/** Per-tab outcome of session deletion, including cascade partial success. */
export interface DeleteSessionResult {
  deleted: string[];
  failed: Array<{ tabId: string; message: string }>;
}


export interface OwnedSessionRecord {
  tabId: string;
  /** UUIDv7 — null until the session materializes on disk (lazy materialization). */
  sessionId: string | null;
  /** Dir NAME under the sessions root (ADR-0003), never a path. */
  lineageDir: string;
  projectCwd: string;
  /**
   * Dedicated git worktree this session runs in; null = the session runs at
   * projectCwd. Post-dates the first schema-1 records — legacy records
   * without the field are normalized to null at parse time.
   */
  worktree: SessionWorktree | null;
  /**
   * Planning-session provenance for a fresh implementation. Post-dates the
   * first schema-1 records — legacy records without the field are normalized
   * to null at parse time.
   */
  planImplementationSource: PlanImplementationSource | null;
  /**
   * Experiment provenance for a session omp-ui launched from the New
   * experiment dialog. Post-dates schema-1; legacy records normalize to null.
   * A `/branch` fork copies null: the checkout is shared, so the DB row stays
   * linked to the original record.
   */
  experiment: SessionExperiment | null;
  launchedAt: string;
  mode: SessionMode;
  /** Agent mode (plan/build) of the last rpc-ui incarnation the plan
   *  extension reported. Post-dates existing records: legacy records without
   *  the field are normalized to "build" at parse time. */
  agentMode: AgentMode;
  /** Compaction method captured for a fresh native session; null for
   *  terminal-origin sessions. Normalized to null at parse time when absent. */
  compactionMethod: string | null;
  /** Session-pinned omp approval mode; null = inherit omp's global/project
   *  tools.approvalMode. Applied as a --config overlay at spawn (ADR-0005
   *  pattern); changing it relaunches. Post-dates schema-1: absent normalizes
   *  to null at parse time. */
  approvalMode: ApprovalMode | null;
  /** The tier this session's fast-mode selection names (issue #719);
   *  null = no omp-ui-side selection (omp's config / CLI `/fast` decides).
   *  Session scope like approvalMode; replayed through the next spawn's
   *  initialCommands. Post-dates schema-1: absent normalizes to null at
   *  parse time. */
  serviceTier: ServiceTier | null;
  /** Main model selected for this session, as omp's `provider/id` selector.
   *  Normalized to null at parse time when absent. */
  model: string | null;
  /** Main-model thinking level selected for this session — a concrete level
   *  word, or `"auto"` (omp's automatic per-prompt selector; applied at spawn
   *  via the `defaultThinkingLevel` settings overlay, never a `:auto` model
   *  suffix). Normalized to null at parse time when absent. */
  thinkingLevel: string | null;
  advisor: boolean;
  /**
   * The `advisor` role this session pins, as omp's `model[:level]` selector.
   * Null defers to omp's own config. omp binds the role at process start, so
   * this is applied as a `--config` overlay at spawn and changing it respawns.
   */
  advisorModel: string | null;
  /**
   * Session-scope subagent model choices (ADR-0031): agent name → omp
   * `model[:level]` selector, `"*"` meaning the session's own model. Applied
   * as a `--config` overlay omp re-reads before every subagent spawn, so
   * changes take effect live with no respawn. Null = no session choice; the
   * inherit-by-default umbrella may then fill the map at spawn. Post-dates
   * the first schema-1 records — legacy records normalize to null.
   */
  subagentModels: SubagentModelMap | null;
  /**
   * Every plan this session proposed for review, newest first (ADR-0033).
   * Only the record of a proposal and its verdict persists — never the gate.
   * Post-dates the first schema-1 records: absent loads as [], and a
   * malformed entry drops only itself, never the session record.
   */
  proposedPlans: ProposedPlan[];
  /** True pins the session write-quiet against the memory system (issue #852):
   *  recall reads, nothing writes. Enforced per-spawn by the omp-ui-private.yml
   *  overlay (the passive autolearn/Mnemopi/Hindsight retain channels, #1094),
   *  a spawn-scoped HINDSIGHT_AUTO_RETAIN=false child-env pin (that variable
   *  outranks every config layer, so the overlay alone is not enough for the
   *  Hindsight channel), and, in rpc-ui, the private-guard bridge
   *  (learn/retain/manage_skill/memory_edit tools).
   *  Post-dates schema-1: absent normalizes to false. */
  private: boolean;
  /** True when the session was started in untrusted-project mode (#1926); permanent for life. */
  untrusted?: boolean;
  /** True for a Chat (CONTEXT.md): an owned session with no Project, run in a
   *  scratch dir under omp-ui's app-data chats root (ADR-0059). projectCwd is
   *  that scratch dir. Post-dates schema-1: absent normalizes to false. */
  chat: boolean;
  /** Set on an Ask chat (#895): the session whose summary is pinned as hidden
   *  context. Null otherwise. Post-dates schema-1: absent normalizes to null. */
  askSource: AskSource | null;
  /** Set on a session started by a Fleet dispatch (issue #899, ADR-0061):
   *  who dispatched it, when, and its dispatch/batch ids. Null otherwise.
   *  Post-dates schema-1: absent normalizes to null. */
  fleet: FleetProvenance | null;
  /** True while the session's title is one omp-ui generated via `/rename`
   *  (issue #804). omp records generator titles with source "user", so this
   *  marker — not the header — is what distinguishes an auto-title from a
   *  typed name. Post-dates schema-1: absent normalizes to false. */
  autoTitled: boolean;
  /** True parks the session in the sidebar's Snoozed section (issues #935, #1323):
   *  idle native sessions hibernate without settling (`settledAtMs` stays null).
   *  Post-dates schema-1: absent normalizes to false. */
  snoozed: boolean;
  /** Epoch ms at which the owning host's main process clears `snoozed` and
   *  stamps `reminderAtMs` (timed snooze, issues #979, #1323). Null for an
   *  indefinite snooze and whenever `snoozed` is false. Post-dates schema-1:
   *  absent normalizes to null. */
  snoozedUntilMs: number | null;
  /** Epoch ms when a timed snooze expired and surfaced the session as a
   *  reminder in the Attention stack (issue #1323); null while snoozed,
   *  settled, or acknowledged (opened/resumed/viewed/dismissed). Post-dates
   *  schema-1: absent normalizes to null. */
  reminderAtMs: number | null;
  /** Epoch ms when the user pinned the session (issue #981); null while
   *  unpinned. An unsettled, non-snoozed pinned session renders in the
   *  sidebar's Pinned group, ordered by this stamp; snoozing keeps the pin
   *  intact so waking restores it to Pinned. The owning host stamps it.
   *  Post-dates schema-1: absent normalizes to null. */
  pinnedAtMs: number | null;
  /** Epoch ms when the session was settled (issue #1137) — by manual Settle,
   *  idle hibernation, plan handoff, worktree finish, or merged pull request;
   *  null while unsettled. Cleared on every spawn or resume. Legacy records on
   *  disk without the field normalize to a non-null stamp at parse time so
   *  pre-existing dormant history stays in Settled on upgrade. */
  settledAtMs: number | null;
  /** The prompt omp-ui holds until the provider's usage window resets
   *  (issue #986); null when none. The owning host's main process sends it
   *  at `sendAtMs` through the normal prompt path. Post-dates schema-1:
   *  absent normalizes to null. */
  heldPrompt: HeldPrompt | null;
  /** The prompt the owning host sends at a scheduled time, once or on a
   *  recurring schedule (issue #987, ADR-0081); null when none. Post-dates
   *  schema-1: absent or malformed normalizes to null. */
  scheduledPrompt: ScheduledPrompt | null;
  /** Routine provenance pinned for the session's lifetime (ADR-0100, #1263);
   *  null for ordinary coding sessions. Post-dates schema-1: absent or
   *  malformed normalizes to null. */
  routine: SessionRoutine | null;
  /** Experimental /swarm membership (ADR-0103, #1492); null for non-swarm sessions.
   *  Forking or branching a session always writes swarm: null. Post-dates schema-1:
   *  absent or malformed normalizes to null at parse time. */
  swarm?: SessionSwarmMembership | null;
  /** Experimental linked plan-to-build review loop membership (issue #1690); null when unlinked.
   *  Forking a session always writes planReview: null. Absent or malformed normalizes to null. */
  planReview?: SessionPlanReviewMembership | null;
  /** Disposable ephemeral fleet workspace staged on a host lacking the repo; null for persistent sessions. */
  ephemeralWorkspace?: FleetEphemeralWorkspace | null;
  /** Pull requests whose head is this session's worktree branch, newest
   *  first, as the owning host's poll last saw them on the forge (issue
   *  #985). Post-dates schema-1: absent or malformed normalizes to []. */
  pullRequests: PullRequestLink[];
  /** Per-session override for settling once every linked pull request is
   *  merged (issue #985); null follows the `autoSettleMergedPullRequests`
   *  setting. Post-dates schema-1: absent normalizes to null. */
  autoSettleOnMerge: boolean | null;
  /** Per-session capability overrides (issue #1431): which MCP servers present
   *  their tools and which skills load in this session. Null = none. Overrides
   *  REPLACE per name: a false name masks that server's tools (MCP) or ignores
   *  that skill's name (skills overlay), a true name restores one config
   *  turned off. Members are always objects (possibly empty) so readers skip
   *  existence checks; the record-level null carries "no overrides". Post-dates
   *  schema-1: absent or malformed normalizes to null at parse time, never a
   *  validity gate. */
  capabilityOverrides: SessionCapabilityOverrides | null;
  cachedTitle: string | null;
  cachedModified: string | null;
  /** Handoff target set only on the source host's read-only copy; null otherwise. */
  movedTo?: SessionMoveRef | null;
  /** Handoff source set only on the target host's row; null otherwise. */
  movedFrom?: SessionMoveRef | null;
  /** Collaborator start/resume attribution & spend cap (issue #1932); null for owner-only sessions. */
  sharedLaunch?: SharedLaunchRecord | null;
}

export interface SharedLaunchActor {
  name: string;
  principalKind: SharePrincipalKind;
  /** Stable personId for named members; guestId for temporary project guests. */
  principalId: string;
  /** ISO-8601 UTC timestamp. */
  at: string;
}

export interface SharedLaunchRecord {
  /** Collaborator who started this session; null when owner-started and later collaborator-resumed. */
  startedBy: SharedLaunchActor | null;
  /** Most recent collaborator who resumed this session; null if never collaborator-resumed. */
  lastResumedBy: SharedLaunchActor | null;
  /** Owner-enforced per-session spending limit in USD; null when inheriting host/project spend cap. */
  maxCostUsd: number | null;
  /** Optional spend warning threshold in USD (derived as 80% of maxCostUsd when capped). */
  warnCostUsd: number | null;
}

export interface SharedLaunchSpawnSpec {
  startedBy: SharedLaunchActor;
  /** Always non-yolo; enforced by parseSpawnRequest and SessionManager. */
  approvalMode: Exclude<ApprovalMode, "yolo">;
  maxCostUsd: number | null;
  warnCostUsd: number | null;
}

export interface SharedResumeSpawnSpec {
  resumedBy: SharedLaunchActor;
  /** Minimum approval floor applied atomically if the record currently has null or "yolo". */
  approvalFloor: Exclude<ApprovalMode, "yolo">;
  /** Optional stricter per-session spend cap applied if tighter than existing cap. */
  maxCostUsd: number | null;
  warnCostUsd: number | null;
}

/**
 * Per-session capability overrides (issue #1431). Keys are the raw names the
 * roster/catalog publishes; values are booleans only.
 */
export interface SessionCapabilityOverrides {
  /** Server name → present its tools in this session. */
  mcpServers: Record<string, boolean>;
  /** Skill name → load this skill in this session. */
  skills: Record<string, boolean>;
}

/** A linked pull request's state; `draft` is an open PR marked draft. */
export type PullRequestState = "open" | "draft" | "merged" | "closed";

/** The head commit's combined check status; null = no checks reported. */
export type PullRequestChecks = "passing" | "failing" | "pending" | null;

/** One pull request linked to a session (issue #985). */
export interface PullRequestLink {
  number: number;
  /** The PR's web page, as the forge reports it. */
  url: string;
  state: PullRequestState;
  checks: PullRequestChecks;
  /** Head commit SHA reported by the forge (40–64 hex chars, lowercase). Omitted when absent. */
  headRefOid?: string;
  /** Epoch ms the forge merged this PR; omitted when not merged or unknown. */
  mergedAtMs?: number;
}

/** One session an automatic merge settle stopped (issue #985): what Undo restores. */
export interface AutoSettledSession {
  tabId: string;
  title: string;
  /** Had a process: Undo resumes it; when false, Undo clears `settledAtMs` via `session:unsettle`. */
  wasLive: boolean;
  /** The settle cleared this snooze; Undo puts it back. */
  snoozed: boolean;
  snoozedUntilMs: number | null;
}

/** Plan-review gate the session's agent is blocked on right now. Main-process owned. */
export interface PendingPlan {
  /** The proposal title as the agent wrote it. */
  title: string;
  /** The one plan artifact, as a local:// URL (matches PlanReviewRequest). */
  planFilePath: string;
  /** Absolute path for plan:read; null when no artifacts dir could be resolved. */
  planAbsPath: string | null;
  /** id of the proposal `extension_ui_request` frame — answering the gate must echo it. */
  frameId: string;
  /** ISO-8601 timestamp of the proposal. */
  proposedAt: string;
  /**
   * SHA-256 (hex) of the artifact bytes main validated before publishing the
   * gate (HTML plans only; absent for markdown). `answerPlanReview` executes
   * only while the artifact still hashes to it (issue #312 follow-up).
   */
  sourceHash?: string;
  /**
   * The review was re-presented through the plan extension's `review` verb
   * (ADR-0033): no agent tool call is blocked on it. Absent otherwise.
   */
  represented?: true;
  /** Native approval select (omp ≥ 19.8.3); Markdown only, no `sourceHash`. */
  native?: true;
}

/** Latest verdict that closed a gate, so renderers that did not answer can settle their rows. */
export interface PlanSettle {
  frameId: string;
  /**
   * `invalidated` is not a user verdict: the gate's validated source changed
   * under review, so no implementation started (issue #312 follow-up).
   * `dismissed` = the user declined a live gate; the turn ended with no
   * implementation and no revision (issue #1012).
   */
  verdict: "executed" | "refined" | "invalidated" | "dismissed";
}

/** One plan a session proposed for review (ADR-0033). Main-process owned, persisted. */
export interface ProposedPlan {
  /** The plan artifact, `local://<slug>-plan.{html,md}` — its identity. */
  key: string;
  /** The proposal title as the review request carried it. */
  title: string;
  /**
   * `pending`: no verdict yet — a live gate while the summary's `pendingPlan`
   * names this key, otherwise an interrupted plan. `invalidated` is not a user
   * verdict (the validated source changed under review). `dismissed` is the
   * user's decision to stop tracking an interrupted plan, or to decline a
   * live gate without executing or revising it (issue #1012).
   */
  status: "pending" | "executed" | "refined" | "invalidated" | "dismissed";
}

/**
 * A fresh session booted without its pinned model, so prompts are refused
 * until the user picks one; the record keeps the pin, so the next spawn
 * retries it. `unreachable`: the pinned model's provider endpoint did not
 * answer at spawn (#932), so omp-ui booted unpinned. `not-found`: omp could
 * not resolve the pinned selector and booted on a fallback it chose itself
 * (#970, omp ≥ 18.14 rejects provider-qualified near matches). A hold from an
 * older remote host carries no `reason` and reads as `unreachable`.
 */
export type ModelHold = UnreachableModelHold | NotFoundModelHold;

export interface UnreachableModelHold {
  reason: "unreachable";
  /** The pinned `provider/id` selector the session would have booted on. */
  model: string;
  provider: string;
  /** `host:port` that did not answer, for the notice. */
  endpoint: string;
}

export interface NotFoundModelHold {
  reason: "not-found";
  /** The selector omp could not resolve, as omp reported it. */
  model: string;
  /** omp's own words: its `--model` error with suggestions when it gave one, else its boot warning. */
  message: string;
}

export interface SessionSummary extends OwnedSessionRecord {
  title: string;
  status: SessionStatus | null;
  live: LiveState;
  pendingPlan: PendingPlan | null;
  planSettle: PlanSettle | null;
  /**
   * The live session's plan status as its plan extension last published it
   * (issue #1457). Ephemeral runtime state like `goal`: never persisted,
   * absent when dormant or from an older remote host.
   */
  plan?: PlanStatus;
  /** Per-process bridge installation; absent for terminal, dormant, and older remote hosts. */
  bridgeAvailability?: {
    plan: boolean;
    advisorStats: boolean;
    /**
     * Owning host drove plan mode natively (omp ≥ 19.8.3) instead of via the
     * plan bridge. Absent on older remote hosts: reads as extension.
     */
    nativePlan?: boolean;
  };
  /** Main-process watchdog aborted a silently wedged turn (issue #248); sidebar badge. */
  streamStalled: boolean;
  /**
   * True while this live session is inside a turn, as the owning instance's
   * frame observer latched it (agent_start … agent_end). Ephemeral runtime
   * state like `streamStalled`, never persisted. Optional so an older remote
   * instance still decodes (issue #434): absent reads as "not known to be
   * running". A terminal session never reports it — omp-ui has no turn
   * signal in a PTY.
   */
  turnRunning?: boolean;
  /**
   * True while the open run sits in a loop pause whose only possible resume
   * is background work — a job result, a child agent's message, or a queued
   * peer message (issue #1204). The owning instance sets it on a non-terminal
   * `agent_end` with `awaitingAsyncWork` and clears it at the next
   * `agent_start` or the run's terminal end. Ephemeral runtime state like
   * `turnRunning`, never persisted; only true while `turnRunning` is. Optional
   * so an older remote instance still decodes: absent reads as "not waiting".
   */
  turnAwaitingAsyncWork?: boolean;
  /**
   * True on a live swarm coordinator while its swarm is active and at least
   * one non-retired, non-paused member is in flight (booting, active turn,
   * awaiting async work, or holding a queued/dispatched wake) and not blocked
   * on human input. Ephemeral runtime state like `turnRunning`, never
   * persisted; absent on non-coordinators, paused/closed swarms, or older
   * remote hosts.
   */
  swarmWorking?: boolean;
  /** True on a linked planner while its active review link is in building / awaiting-planner / reviewing
   *  and neither side is blocked on a human answer. Ephemeral runtime state; never persisted. */
  planReviewWorking?: boolean;
  /**
   * True while the owning instance is blocked on a human answer this client
   * could give now — a pending plan gate or an unanswered blocking dialog
   * (select / confirm / input / editor). Ephemeral runtime state like
   * `turnRunning`, never persisted. Optional so an older remote instance still
   * decodes (issue #436): absent reads as "not awaiting". A terminal session
   * always reports false — a PTY raises no rpc dialogs.
   */
  awaitingHumanAnswer?: boolean;
  /**
   * The blocking-dialog frames this session is currently blocked on, in
   * arrival order, with the plan-review select excluded (that gate owns its
   * own frame — issue #555). Ephemeral like `pendingPlan`: the live child
   * blocks; a session with no process reports none. Absent from an older
   * host's summary, so a renderer only reconciles when it is defined —
   * never clears a real queue on undefined.
   */
  pendingDialogs?: RpcFrame[];
  /**
   * The agent's project request this session is held on (#1228, ADR-0099):
   * an add or clone on this computer waiting for the user's card answer.
   * Ephemeral like `pendingDialogs`: main holds it in memory and it dies with
   * the host call. Absent from an older host's summary, which a client reads
   * as none.
   */
  projectRequest?: ProjectRequestPrompt | null;
  /**
   * The latest git clone progress line while this session's local project
   * request is cloning (#1395). Ephemeral like `projectRequest`: main holds it
   * in memory and it dies with the host call. Null or absent means no clone is
   * running.
   */
  cloneProgress?: string | null;
  /**
   * The agent's session-secret request this session is held on (ADR-0105):
   * either a first-time secret entry card or a 1-click held-secret reuse card.
   * Ephemeral, never persisted, and carries zero secret bytes.
   */
  secretRequest?: SecretRequestPrompt | null;
  /**
   * Non-sensitive metadata for secrets currently held in RAM for this tab
   * (ADR-0105). Ephemeral, never persisted, never includes secret values.
   */
  heldSecrets?: HeldSecretSummary[];
  /**
   * The live session's goal state as omp last reported it (ADR-0046). omp's
   * runtime inside the child owns it; main mirrors the last value omp reported
   * over goal responses, get_state, and goal_updated. Ephemeral runtime state
   * like `pendingPlan`: never persisted. Absent means no live process has
   * reported; null means a live process reports no goal.
   */
  goal?: GoalState | null;
  /** The live session's `/loop` state as omp last reported it (omp 19.8.7, issue #1872). */
  loop?: LoopState | null;
  /**
   * The live session's vibe snapshot as its own bridge published it (issue #683).
   * Ephemeral runtime state like `goal`: never persisted, absent for a session
   * with no live vibe bridge, and never a copy of omp's worker state — omp's
   * runtime inside the child stays the only owner.
   */
  vibe?: VibeSnapshot;
  /**
   * The live session's autoresearch snapshot as its own bridge published it
   * (ADR-0030). Ephemeral runtime state like `goal`: never persisted, absent
   * for a session with no live autoresearch bridge, and never a copy of omp's
   * run data — the DB stays the record of runs.
   */
  autoresearch?: AutoresearchSnapshot;
  /**
   * Set while the live session is held on an unreachable pinned model (#932).
   * Ephemeral like `goal`: never persisted. Optional so an older remote host
   * still decodes; absent or null reads as "not held".
   */
  modelHold?: ModelHold | null;
  /**
   * The owned session this one was forked from (CONTEXT.md **Fork**): derived
   * on every state build from the transcript header's `parentSession`, matched
   * to the record on the same host whose lineage dir holds that file. Null
   * when not a fork, when the source record is gone, or when the parent sits
   * in this session's own lineage dir. Never persisted. Optional so an older
   * remote host still decodes; absent reads as null.
   */
  forkSourceTabId?: string | null;
  /**
   * Whole-session spend (main + in-process subagents, ADR-0056). Sourced from
   * the live spend bridge while running, or the mtime-cached transcript scan
   * when dormant/archived; null when unpersisted, missing, or unreadable.
   * Ephemeral projection — never persisted in registry.json. Optional so an
   * older remote host still decodes; absent reads as unknown.
   */
  spend?: SpendTotals | null;
}

export interface ProjectGroup {
  project: ProjectRecord;
  sessions: SessionSummary[];
}

/**
 * Instance-only spawn selectors this app instance forces at the spawn choke
 * point (docs/development.md). Serialized projection of the main-process
 * `SpawnGate`; never persisted, never a session or project pin.
 */
export interface SpawnGateState {
  /** Instance-only selectors; null means this role is not overridden. */
  model: string | null;
  advisorModel: string | null;
}

/** Optional on early and older hosts. Missing protocol means unavailable; never broadcast agent content. */
interface AgentAvailability {
  persistentAgentsEnabled?: boolean;
  agentsProtocol?: 1;
  agentFeatures?: AgentFeatures;
}

type BackendBroadcastSettings = Omit<
  RegistrySettings,
  | "memoryDefaultsSeeded"
  | "autoThinkingDefaultSeeded"
  | "hibernateManualDefaultSeeded"
  | "experimentsFlagSplitSeeded"
  | "councilDefaultOnSeeded"
  | "themeAgentAccessDefaultOnSeeded"
  | "artifactLibraryDefaultOnSeeded"
  | "streamStallTenMinDefaultSeeded"
  | "swarmDefaultOnSeeded"
  | "transcriptStyleCleanDefaultSeeded"
  | "fleetCeilingUnifiedSeeded"
  | "settledRetentionDefaultSeeded"
  | "remoteEnabled"
  | "remoteBind"
  | "remotePort"
  | "remoteTlsMode"
  | "remoteAdvertiseLan"
  | "remotePublicOrigin"
  | "remoteToken"
  | "remotePasswordHash"
  | "remotePasswordSalt"
  | "instanceId"
  | "councilRoster"
  | "chatLastModel"
  | "chatLastThinkingLevel"
  | "webhooksEnabled"
  | "mcpEndpointEnabled"
  | "telemetryThemesConsentId"
  | "persistentAgentsEnabled"
>;

export interface BackendState extends BackendBroadcastSettings, AgentAvailability {
  /** Experimental native sharing gate. Defaults to false on older hosts. */
  nativeSharingEnabled: boolean;
  /** Non-null only for a guest browser viewing one shared native session. */
  guestSession: NativeShareGuestView | null;
  /** Derived from local theme telemetry consent; never includes the consent identifier. */
  telemetryThemesEnabled: boolean;
  projects: ProjectGroup[];
  /** This host's Chats (CONTEXT.md), in registry order (insertion, newest
   *  first). Never part of `projects`, never in RemoteInstanceSummary: chats
   *  are host-local. */
  chats: SessionSummary[];
  /** Ephemeral fleet sessions staged on this host without registering a Project. */
  ephemeralSessions?: SessionSummary[];
  /** This instance's dev/test spawn selectors; not persisted, not a pin. */
  spawnGate: SpawnGateState;
  /** Joined remote instances and their registries (issue #416); never persisted here, never carries a credential. */
  remoteInstances: RemoteInstanceSummary[];
  /** Fleet dispatches whose outcome this app could not learn (issue #899):
   *  in memory only, cleared once a session carrying the dispatchId appears. */
  fleetPending: FleetPendingDispatch[];
  /** Fleet terminals this app opened on members (issue #991): in memory only, never persisted. */
  fleetTerminals: FleetTerminalRecord[];
  /** Per-peer Fleet identities registered on this host (token hashes stripped). Optional for older peers. */
  fleetPeers?: FleetPeerView[];
  /** Inbound mutual-join return invites awaiting user approval on this host. Optional for older peers. */
  fleetPendingReturnInvites?: FleetPendingReturnInvite[];
  /** Active and recent swarms owned by this host (ADR-0103, #1492); compact summaries only. */
  swarms: SwarmSummary[];
  /** Active and recent linked plan-to-build review loops owned by this host (issue #1690). */
  planReviews?: PlanReviewSummary[];
}

/**
 * Busy-route mention resolution result (see core/mention-resolve.ts). omp only
 * extracts `@path` mentions on the idle prompt path; on steer/follow_up omp-ui
 * inlines the contents itself and hands them back in this shape.
 */
export interface ResolvedMentionContext {
  /** Appended after the draft message; "" when nothing resolved. */
  contextText: string;
  /** Mentioned images that ride the prompt frame's `images` field. */
  images: ImageAttachment[];
}

/**
 * Working-tree state of a project's git repo (see readBranchDiff). Null
 * repoRoot means the project is not inside a git repository.
 */
export interface BranchDiff {
  /** Active branch name; null when detached or not a git repo. */
  branch: string | null;
  /** Repo root the branch lives in — the diff is read relative to it. */
  repoRoot: string | null;
  /** Tracked-file unified diff, verbatim: from `mergeBase` when one resolved, else `git diff HEAD`. */
  diff: string;
  /** New untracked files, read as creates. Oversized files are skipped. */
  untracked: Array<{ path: string; text: string; binary: boolean }>;
  /**
   * Merge-base commit the diff is taken from when a base (recorded or
   * auto-resolved) was supplied and resolvable; null = ordinary diff vs HEAD.
   */
  mergeBase: string | null;
  /**
   * Ref the merge-base was resolved against — the recorded worktree base,
   * the auto-resolved default branch, or the current branch's upstream
   * (issue #711); null when the diff
   * is vs HEAD. The renderer uses it for the "since <base>" chip and the
   * clean-state hint when no base was passed in.
   */
  baseRef: string | null;
}

/** Line totals for the same comparison as BranchDiff, plus what a commit would take. */
export interface BranchDiffStat {
  /** Null when the path is not inside a git repository. */
  repoRoot: string | null;
  added: number;
  removed: number;
  /** Paths with staged, unstaged, or untracked changes. */
  uncommittedFiles: number;
}

/** One load sample of the host that owns a session. */
export interface HostStats {
  cpuCount: number;
  /** 0..1, or null when the sample window saw no ticks. */
  cpuUtilization: number | null;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
  /** The drive holding the requested path; null when it cannot be read. */
  disk: { totalBytes: number; availableBytes: number } | null;
}

/**
 * Bounded 1-based line slice read from a text file inside a registered project
 * or worktree checkout, used to expand unmodified context gaps in diffs (#1430).
 */
export interface BranchFileLines {
  /** 1-based inclusive starting line number of `lines[0]`. */
  startLine: number;
  /** Lines in `[startLine, startLine + lines.length - 1]`. */
  lines: string[];
  /** Total number of lines in the file on disk. */
  totalLines: number;
}

/** Confined UTF-8 file read result for the built-in Editor pane (#1437). */
export type ProjectFileReadResult =
  | {
      ok: true;
      /** Display path: project/git-root relative when confined, POSIX realpath when outsideProject. */
      path: string;
      /** Resolved real absolute path on the owning host. */
      absPath: string;
      /** True when the resolved realpath lies outside projectCwd and its enclosing git root. */
      outsideProject?: boolean;
      content: string;
      mtimeMs: number;
      size: number;
    }
  | { ok: false; reason: "outside" | "not-found" | "not-file" }
  | { ok: false; reason: "binary"; size: number }
  | { ok: false; reason: "too-large"; size: number; maxBytes: number }
  | { ok: false; reason: "read-error"; message: string };

/** Confined UTF-8 file write result for the built-in Editor pane (#1437). */
export type ProjectFileWriteResult =
  | { ok: true; mtimeMs: number; size: number }
  | { ok: false; reason: "outside" | "forbidden" | "not-found" | "not-file" }
  | { ok: false; reason: "too-large"; maxBytes: number }
  | { ok: false; reason: "conflict"; mtimeMs: number }
  | { ok: false; reason: "write-error"; message: string };

/** Media payload shared by confined project and local readers. data is bare base64. */
export interface MediaBytesPayload {
  previewKind: MediaPreviewKind;
  mime: string;
  animated: boolean;
  data: string;
  size: number;
  mtimeMs: number;
}

/** Confined media preview bytes read for the built-in Editor pane and transcript cards. */
export type ProjectFileBytesResult =
  | {
      ok: true;
      /** Display path: project/git-root relative when confined, POSIX realpath when outsideProject. */
      path: string;
      /** Resolved real absolute path on the owning host. */
      absPath: string;
      outsideProject?: boolean;
      metadata: MediaBytesPayload;
    }
  | { ok: false; reason: "outside" | "forbidden" | "not-found" | "not-file" }
  | { ok: false; reason: "too-large"; size: number; maxBytes: number; previewKind: MediaPreviewKind }
  | { ok: false; reason: "unsupported"; size?: number }
  | { ok: false; reason: "read-error"; message: string };

/** Media preview bytes payload including 3D mesh variant for eval outputs (#1991). */
export type EvalMediaBytesPayload =
  | MediaBytesPayload
  | {
      previewKind: "mesh";
      mime: string;
      animated: false;
      data: string;
      size: number;
      mtimeMs: number;
    };

/** Confined read result for an eval-emitted media output path (#1991). */
export type EvalMediaReadResult =
  | { ok: true; metadata: EvalMediaBytesPayload }
  | { ok: false; reason: "unavailable" | "unsupported" }
  | { ok: false; reason: "too-large"; size: number; maxBytes: number }
  | { ok: false; reason: "read-error"; message: string };

/** Session-local read result for `local://<value>` Editor pane files and transcript cards. */
export type LocalFileReadResult =
  | { ok: true; kind: "text"; path: string; content: string; size: number; mtimeMs: number }
  | { ok: true; kind: "bytes"; path: string; metadata: MediaBytesPayload }
  | { ok: false; reason: "outside" | "not-found" | "not-file" | "legacy" }
  | { ok: false; reason: "too-large"; size: number; maxBytes: number; previewKind: PreviewKind | "text" }
  | { ok: false; reason: "unsupported"; size?: number }
  | { ok: false; reason: "read-error"; message: string };

/**
 * Controls whether listBranches may refresh the current branch's configured
 * remote before reading its divergence.
 */
export interface BranchListOptions {
  fetchUpstream?: boolean;
}

/**
 * Local-branch listing and upstream state of a project's git repo (see
 * listBranches). Null repoRoot means the project is not inside a git
 * repository.
 */
export interface BranchList {
  /** Null when projectCwd is not inside a git repository. */
  repoRoot: string | null;
  /** Current branch; null on a detached HEAD. */
  current: string | null;
  /** Local branches, default branch first, then alphabetical. */
  branches: string[];
  /** The repo's default branch when one can be determined. */
  defaultBranch: string | null;
  /** Configured upstream's short ref; null when no upstream is configured. */
  upstreamRef: string | null;
  /** Configured upstream's remote name, including `.` for a local upstream. */
  upstreamRemote: string | null;
  /** Whether the configured upstream currently resolves to a local tracking ref. */
  hasUpstream: boolean;
  /** Commits on the current branch but not its upstream. */
  ahead: number;
  /** Commits on the upstream but not the current branch. */
  behind: number;
  /** True when the checkout holds a merge stopped on conflicts (MERGE_HEAD present). Worktree-scoped, like MERGE_HEAD itself. */
  mergeInProgress: boolean;
  /** Unix timestamp in milliseconds of the last successful network refresh. */
  upstreamFetchedAt: number | null;
  /** Most recent network refresh error, retained until a refresh succeeds. */
  upstreamRefreshError: string | null;
  /**
   * The remote the push flow targets when a branch has no configured upstream:
   * `origin` when it exists, else the repo's single remote, else null (issue #414).
   */
  defaultRemote: string | null;
  /**
   * Local branches currently checked out in another worktree (excluding
   * repoRoot itself). Maps branch name -> absolute worktree path on the
   * owning host. Optional so older remote hosts still decode cleanly.
   */
  worktrees?: Record<string, string>;
}

export type SpawnWorktree =
  | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
  | { checkout: { branch: string } }
  | { reuse: SessionWorktree }
  | null;

interface NewSpawnRequestBase {
  origin: "new";
  projectCwd: string;
  advisor: boolean;
  /** omp `model[:level]` selector for the advisor role; null uses omp's config. */
  advisorModel?: string | null;
  cols: number;
  rows: number;
  worktree: SpawnWorktree;
  /** Provenance to persist on a fresh implementation session. */
  planImplementationSource?: PlanImplementationSource | null;
  /** Experiment provenance to persist on a fresh experiment session (rpc-ui only). */
  experiment?: SessionExperiment | null;
  /** True spawns a private session (issue #852): pinned write-quiet against
   *  the memory system. Absent = false; never a default, never inherited from
   *  project state. The flag lives on the record from here on — resume
   *  requests carry no key for it. */
  private?: boolean;
  /** True spawns an untrusted-project session (#1926): omp ignores project config/instructions/extensions. */
  untrusted?: boolean;
  /** Per-session capability overrides for a FRESH session (issue #1431);
   *  resume requests carry no key — the record already holds it. Absent =
   *  none (null). */
  capabilityOverrides?: SessionCapabilityOverrides | null;
  askSource?: never;
}

export interface NewPtySpawnRequest extends NewSpawnRequestBase {
  mode: "pty";
  planMode?: never;
  chat?: never;
  fleet?: never;
  swarm?: never;
  planReview?: never;
}

export interface NewRpcSpawnRequest extends NewSpawnRequestBase {
  mode: "rpc-ui";
  /** Omitted fresh sessions follow the configured default agent mode. */
  planMode?: boolean;
  chat?: never;
  /** A Fleet dispatch (issue #899, ADR-0061): the owner records the
   *  provenance, stages the prompt, and delivers it as the first turn. */
  fleet?: FleetSpawnSpec;
  /** Internal /swarm worker spawn spec (ADR-0103, #1492); rejected on pty, chat, resume, or fleet requests. */
  swarm?: SwarmSpawnSpec;
  /** Internal linked plan-review builder membership (issue #1690); rejected on pty, chat, resume, fleet, swarm, or experiment. */
  planReview?: SessionPlanReviewMembership;
  /** Top-level disposable ephemeral workspace for interactive remote sessions. */
  ephemeralWorkspace?: FleetEphemeralWorkspace | null;
  /** Soft preferred model selector (`provider/id`) used when no project/fleet pin applies. */
  preferredModel?: string;
  /** RAM-only per-session provider env vars forwarded from orchestrator; never persisted or logged. */
  ephemeralProviderEnv?: Record<string, string>;
  /** Collaborator-started session spec (issue #1932); rejected on pty, chat, private, fleet, swarm, or planReview. */
  sharedLaunch?: SharedLaunchSpawnSpec;
}

interface ResumeSpawnRequestBase {
  origin: "resume";
  resumeTabId: string;
  cols: number;
  rows: number;
  /** Omitted overrides retain the persisted session value. */
  advisor?: boolean;
  advisorModel?: string | null;
  /** omp `provider/id` selector forcing the relaunched model (issue #774:
   *  the recovery resume after `Could not restore model`). Absent leaves the
   *  spawn args byte-identical to a plain resume — omp restores the model
   *  the transcript saved. */
  model?: string;
  /** #872: relaunch with omp `--restore` — the interrupted turn and its
   *  subagents continue, not just the transcript. PTY mode only (the binary
   *  refuses --restore with --mode), ignored without a session id. */
  restore?: boolean;
  /** Renderer-retained transcript digest for a restart whose omp transcript
   *  never materialized (#824). Ignored when a real --resume target exists. */
  carryoverContext?: string;
  /** Collaborator-resumed session spec (issue #1932); rejected on pty. */
  sharedResume?: SharedResumeSpawnSpec;
  projectCwd?: never;
  worktree?: never;
  planImplementationSource?: never;
  experiment?: never;
  askSource?: never;
  fleet?: never;
}

export type ResumeSpawnRequest = ResumeSpawnRequestBase &
  (
    | { mode: "pty"; planMode?: never }
    | { mode?: "rpc-ui"; planMode?: boolean }
  );

/** A fresh Chat (ADR-0059): main mints the scratch cwd, so no projectCwd rides
 *  the wire; always native, never a worktree, never plan mode. */
export interface NewChatSpawnRequest {
  origin: "new";
  chat: true;
  mode: "rpc-ui";
  advisor: boolean;
  advisorModel?: string | null;
  cols: number;
  rows: number;
  private?: boolean;
  /** Start an Ask chat about this local session; main resolves and validates it. */
  askSource?: { tabId: string; title: string };
  projectCwd?: never;
  worktree?: never;
  planMode?: never;
  planImplementationSource?: never;
  experiment?: never;
  fleet?: never;
}

export type SpawnRequest =
  | NewPtySpawnRequest
  | NewRpcSpawnRequest
  | NewChatSpawnRequest
  | ResumeSpawnRequest;

/** Every spawn SessionManager.spawnInner accepts: a chat is rewritten to a
 *  NewRpcSpawnRequest carrying its minted scratch cwd before it gets there. */
export type ProjectSpawnRequest = Exclude<SpawnRequest, NewChatSpawnRequest>;

/** What `session:spawn` answers. `choice` rides only a fleet spawn's answer (#956): the model and level its record started with. */
export interface SpawnAnswer {
  tabId: string;
  choice?: FleetModelChoice;
}

/** omp's own advisor defaults, read from its config (see core/omp-config.ts). */
export interface AdvisorDefaults {
  enabled: boolean;
  /** `modelRoles.advisor` as written, or null when omp resolves it in code. */
  model: string | null;
}

/**
 * omp's own settings, as the settings surface's omp page sees them (see
 * core/omp-settings.ts). Declared here so the shared channel spec can stay
 * transport-agnostic.
 */
export type OmpSettingType = "boolean" | "number" | "string" | "enum" | "array" | "record";
export type OmpSettingValue =
  | boolean
  | number
  | string
  | string[]
  | Record<string, unknown>[]
  | Record<string, unknown>;
/** Which config layer supplies a value, per omp's own merge order. */
export type OmpSettingLayer = "default" | "global" | "project";

export interface OmpSettingEntry {
  key: string;
  type: OmpSettingType;
  /** omp's own description; "" when it ships none. */
  description: string;
  /** Effective value for the read's projectCwd; undefined = unset. */
  value: OmpSettingValue | undefined;
  /** Global-layer value; undefined = unset at that layer. REPLACE-not-merge
   *  records (`modelRoles`, `task.agentModelOverrides`) merge edits against
   *  THIS, never against `value`, so a project value is not baked into the
   *  global file. */
  globalValue: OmpSettingValue | undefined;
  /** Enum members, in omp's order; null for non-enum types. */
  options: string[] | null;
  layer: OmpSettingLayer;
}

/** The project layer's `task.agentModelOverrides`, read for the subagent models section (ADR-0031). */
export interface ProjectSubagentModelsResult {
  /** The project layer's own map; {} when absent or not a map. */
  map: SubagentModelMap;
  /** The raw layer read, so an `unsupported` shape surfaces verbatim. */
  layer: ProjectConfigMapRead;
}

/** The project layer's OWN scalar for one key path, read for a section that edits both layers. */
export interface ProjectScalarResult {
  /** The project layer's own value; undefined when absent or the file holds nothing readable. */
  value: ProjectConfigValue | undefined;
  /** The raw layer read, so an `unsupported` shape surfaces verbatim. */
  layer: ProjectConfigRead;
}

/** The `session.*` spend-cap child keys omp 18.13 reads (issue #952). */
export type SpendCapKey = "warnCost" | "maxCost";

/** The project layer's own spend caps, each read like a ProjectScalarResult. */
export interface ProjectSpendCapsResult {
  warnCost: ProjectScalarResult;
  maxCost: ProjectScalarResult;
}

export interface OmpSettingsSnapshot {
  /** Only the allowlisted keys omp actually knows, in OMP_SETTING_KEYS order. */
  entries: OmpSettingEntry[];
  /** Absolute path of omp's agent config dir (core `getOmpAgentDir()`). */
  agentDir: string | null;
  /** The project layer file that was accounted for, when it exists. */
  projectConfigPath: string | null;
  /** Non-null when omp could not be run at all; entries is then empty. */
  error: string | null;
}

/**
 * The web-search provider ids the installed omp publishes (see core/omp-settings.ts).
 * Declared here so the shared channel spec stays transport-agnostic.
 */
export interface WebSearchProviderSnapshot {
  /** omp's own provider ids in omp's catalog order. */
  providers: string[];
  /** False when this omp published nothing; the page then lists configured ids only. */
  discovered: boolean;
  /** Short synthetic reason when discovery failed; never omp's raw stderr. Null on success. */
  error: string | null;
}

/**
 * The result of omp's own `setup python --check --json` probe, read by the
 * main process (core/python-check.ts, issue #671). Declared here so the
 * shared channel spec stays transport-agnostic.
 */
export interface PythonCheckSnapshot {
  /** "ok" — omp resolved a usable interpreter. "unavailable" — it did not.
   *  "error" — the probe itself could not run or could not be understood. */
  status: "ok" | "unavailable" | "error";
  /** The interpreter omp named, on a pass and on a configured-but-broken
   *  fail (verified: `available:false` still reports the configured path). */
  pythonPath: string | null;
  /** First line of `<pythonPath> --version`, when a pass let us ask. */
  version: string | null;
  /** Short reason when status is "error"; null otherwise. */
  error: string | null;
}

/**
 * One skill file discovered on disk at a scope (issue #383, ADR-0025). A
 * capability catalog entry is config truth — what omp CAN load — never a
 * claim that a live session loaded it; the roster in the session-pinned
 * viewer remains bridge truth (#374).
 */
export interface SkillCatalogEntry {
  name: string;
  description: string;
  /** SKILL.md path, verbatim; display truncation is the renderer's choice. */
  filePath: string;
  origin: SkillOrigin;
  scope: "user" | "project";
  /** Matches `skills.ignoredSkills` (or is excluded by `skills.includeSkills`). */
  ignored: boolean;
  /** The root's `skills.enableX` gate; true when the root has no gate. */
  gateEnabled: boolean;
  /** The gate key when the root has one; null when ungated. */
  gateKey: string | null;
  /** SKILL.md `hide`/`disableModelInvocation`; null when the field is absent. */
  hidden: boolean | null;
  /** SKILL.md `enabled: false` — omp's scan drops the file before anything else. */
  disabledInFile: boolean;
  /** Label of the winning entry (`origin:path`) when a higher-precedence root has the same name. */
  shadowedBy: string | null;
}

/** One root the skills walk looked at — the "where did we look" disclosure. */
export interface SkillRootInfo {
  origin: SkillOrigin;
  scope: "user" | "project";
  path: string;
  exists: boolean;
  gateEnabled: boolean;
}

export interface SkillsAtScope {
  status: "available";
  items: SkillCatalogEntry[];
  roots: SkillRootInfo[];
  /** Effective `skills.enabled`; false locks every skills switch. */
  masterEnabled: boolean;
  /** Effective `skills.enableSkillCommands`. */
  skillCommandsEnabled: boolean;
  /** omp's curated/bundled skills are embedded in the binary, not on disk. */
  note: "bundles-not-listed" | null;
  /** The walk hit its file cap; the list is not the whole truth. */
  truncated: boolean;
}

export interface ToolsAtScope {
  status: "available";
  items: Array<{
    tool: string;
    /** The `<tool>.enabled` settings key this gate writes. */
    key: string;
    /** Effective value; null when omp publishes the key without a boolean. */
    enabled: boolean | null;
    layer: OmpSettingLayer;
  }>;
}

export interface ScopedCapabilitiesResult {
  skills: SkillsAtScope | { status: "error"; message: string };
  tools: ToolsAtScope | { status: "error"; message: string };
  /** omp's agent config dir, from core's own resolution (not from omp). */
  agentDir: string | null;
  /** The project-layer config file that was accounted for, when it exists. */
  projectConfigPath: string | null;
  ompVersion: string | null;
}

export type WatchdogScope = "user" | "project";

export interface WatchdogAdvisorEntry {
  name: string;
  model: string | null;
  /** null = omitted (omp's default tools). */
  tools: string[] | null;
  instructions: string | null;
  enabled: boolean | null;
  maxNotesPerUpdate: number | null;
}

export interface WatchdogDocument {
  instructions: string | null;
  maxNotesPerUpdate: number | null;
  advisors: WatchdogAdvisorEntry[];
}

export interface WatchdogFileView {
  scope: WatchdogScope;
  path: string;
  exists: boolean;
  /** sha1 of the file text; null when absent. */
  hash: string | null;
  document: WatchdogDocument;
  /** Reasons a save would lose data; Save is disabled while non-empty. */
  blocking: string[];
  /** Non-blocking caveats. */
  notices: string[];
}

export interface WatchdogEffectiveAdvisor {
  name: string;
  slug: string;
  sourcePath: string;
  sourceScope: WatchdogScope;
  model: string | null;
  tools: string[];
  toolsExplicit: boolean;
  enabled: boolean;
  instructions: string | null;
  maxNotesPerUpdate: number | null;
}

export type WatchdogRosterResult =
  | {
      status: "available";
      user: WatchdogFileView;
      project: WatchdogFileView | null;
      /** The host's installed omp version (null = unknown). */
      ompVersion: string | null;
      effective: WatchdogEffectiveAdvisor[];
      /** Paths of files contributing file-level instructions — WATCHDOG.yml scopes with an `instructions:` value and every discovered WATCHDOG.md. */
      sharedInstructions: string[];
      /** Discovered files that are neither editable target, including read-only WATCHDOG.md instruction files. */
      otherFiles: string[];
      warnings: string[];
    }
  | { status: "error"; message: string };

export interface WatchdogWriteRequest {
  scopeCwd: string | null;
  scope: WatchdogScope;
  baseHash: string | null;
  document: WatchdogDocument;
}

/**
 * One capability mutation, routed by scope (issue #383): a null `scopeCwd`
 * writes omp's global layer through `omp config set`; a working tree writes
 * that tree's `.omp/config.yml` through core's line-scoped editor. A mutation
 * never crosses scopes.
 */
export type ScopedCapabilityMutation = { scopeCwd: string | null } & (
  | { kind: "tool"; tool: string; enabled: boolean }
  | { kind: "skill-ignore"; name: string; ignored: boolean }
  | { kind: "skill-gate"; key: string; enabled: boolean }
);


/** The config sources omp-ui resolves MCP servers from (see core/mcp-config.ts). */
export type McpServerSource =
  | "native"
  | "claude"
  | "gemini"
  | "opencode"
  | "cursor"
  | "windsurf"
  | "vscode"
  | "mcp-json";

/**
 * One MCP server definition row for the manager modal. Redacted at the core
 * boundary: `env`, `headers`, `auth`, and `oauth` values never cross into the
 * renderer, and http/sse endpoints carry no userinfo or query string.
 */
export interface McpServerEntry {
  name: string;
  transport: "stdio" | "http" | "sse";
  /** stdio: command + args; http/sse: url with userinfo+query stripped. */
  endpoint: string;
  source: McpServerSource;
  scope: "project" | "user";
  /** Absolute path of the defining file (display only; renderer never writes). */
  sourcePath: string;
  /** False on shadowed duplicate rows (a higher-priority source claimed the name). */
  effective: boolean;
  /** `"<source>:<sourcePath>"` of the winning entry, on shadowed rows only. */
  shadowedBy?: string;
  state: "enabled" | "disabled";
  disabledBy?: "config" | "denylist" | "disabledExtensions";
  /**
   * Set on a row that stays ON only because a config layer's
   * `enabledExtensions` rescues it from a `disabledExtensions` entry naming it
   * (omp ≥ 19.4.11, issue #1688). The MCP manager shows why the server is not
   * off despite the disable, and a Settings disable cannot silently win —
   * omp's subtraction outranks every disable layer.
   */
  keptEnabledBy?: "enabledExtensions";
  /**
   * Set when the user-level allowlist (`enabledServers`) is the only reason
   * this row is ON — its own source says `enabled: false`. omp's suppression
   * rule (`loadAllMCPConfigs`) reads that list solely from the user file, so
   * a project-scope disable of such a row can only take effect by clearing
   * the global force-enable; `disableReach` says what that costs.
   */
  enabledBy?: "allowlist";
  /**
   * Only on an `enabledBy: "allowlist"` row: how far a project-scope disable
   * reaches. "project" — nothing outside this project loses the server,
   * because the global-scope winner is writable (the writer flips it to
   * `enabled: true` before dropping the pin) or nothing outside depends on
   * the pin at all. "global" — the global winner is a tool-owned file omp-ui
   * never mutates, so dropping the pin turns the server off everywhere.
   */
  disableReach?: "project" | "global";
  /** native | mcp-json files are writable; tool-owned files are not. */
  writable: boolean;
}

export interface McpServersResult {
  servers: McpServerEntry[];
  /** Malformed/unreadable source files; the list still renders. */
  errors: Array<{ path: string; message: string }>;
}

export interface McpSetEnabledRequest {
  /**
   * null = global scope: user-level sources only, no project candidates.
   * Non-null names the working tree whose project-scope config decides —
   * for a worktree session that is its checkout, not the project root.
   */
  projectCwd: string | null;
  name: string;
  /**
   * Global scope only (writable native | mcp-json sources); ignored when
   * `projectCwd` is non-null — the project writer resolves the winner itself.
   */
  sourcePath?: string;
  enabled: boolean;
}

/**
 * The console program that runs `omp login <providerId>` in the PTY: the
 * risk-warning providers whose sign-in omp's rpc `login` refuses (issue #1197).
 * Carries the provider id because the spawn is per-provider, unlike the plain
 * literal programs; main validates the id against its own terminal-login roster.
 */
export interface OmpLoginProgram {
  readonly program: "omp-login";
  readonly providerId: string;
}

/** Which program the tab's console-drawer PTY runs — a login shell, an omp TUI for a handoff (issue #243), or `omp login <providerId>` for a terminal-only sign-in (issue #1197). */
export type ConsoleProgram = "shell" | "omp-tui" | OmpLoginProgram;

/** One directory candidate from browseDirectories. */
export interface DirBrowseEntry {
  /** Basename, e.g. "omp-ui". */
  name: string;
  /** Absolute path of this entry. */
  fullPath: string;
}

/** Result of a browseDirectories call (see core/dir-browse.ts). */
export interface DirBrowseResult {
  /** The directory that was listed (absolute); "" when the input was invalid. */
  parentPath: string;
  /** Directories only, name-sorted. Empty on any error. */
  entries: DirBrowseEntry[];
  /** invalid = not a ~/ or absolute path; missing = ENOENT/ENOTDIR; denied = EACCES/EPERM. */
  error: "invalid" | "missing" | "denied" | null;
}

/** One Vault registry row (CONTEXT.md "Vault registry"). `name` is the folder basename and the row's key. */
export interface VaultRegistryEntry {
  name: string;
  /** Absolute folder path exactly as resolved at add time. */
  path: string;
  /** Vault-relative, normalized by normalizeHomeFolder: "omp-ui/" form, one trailing slash. */
  homeFolder: string;
  /** #758 toggle: explicit-path tools (_append, _edit, _link) may write anywhere in the vault. */
  allowWritesOutsideHome: boolean;
}

/**
 * Where a project's Vault notes live (#787 follow-up, #794). key is the
 * lowercased remote web path ("lankfordai/omp-ui"), recorded in the Index note
 * as `project-key`; null without a web remote. folder is vault-relative below
 * the Home folder, no leading or trailing slash. legacy names the
 * single-segment folders older omp-ui versions wrote this project into; null
 * when key is null. An empty `plain` means "no plain sweep".
 */
export interface VaultProjectIdentity {
  key: string | null;
  folder: string;
  indexTitle: string;
  legacy: { suffixed: string | null; plain: string } | null;
}

export interface VaultRegistry {
  vaults: VaultRegistryEntry[];
  /** Name of the Default write vault; null only when `vaults` is empty. */
  defaultWriteVault: string | null;
}

/** Whose voice the agent uses in vault note bodies (#793). */
export type VaultNoteVoice = "user" | "assistant";

export type VaultRowStatus = "ok" | "no-obsidian-dir" | "missing" | "refused-root";
export interface ObsidianListEntry { id: string; path: string; open: boolean }
export interface VaultDetection {
  /** obsidian.json that answered, or null when none of the per-OS candidates exists. */
  obsidianListFile: string | null;
  /** registeredAs: the registry name whose realpath equals this entry's, else null (drives the import dialog's "added" chip). */
  obsidianList: Array<ObsidianListEntry & { registeredAs: string | null }>;
  /** obsidian.json `"cli": true`. Never probed by running the binary (#761 M3). */
  cliRegistered: boolean;
  /** Electron app.getApplicationNameForProtocol("obsidian://") !== "". */
  uriHandler: boolean;
  /** Keyed by registry name. */
  rows: Record<string, { status: VaultRowStatus; inObsidianList: boolean; obsidianId: string | null }>;
}

/** Which interface the embedded remote server binds to. */
export type RemoteBind = "localhost" | "lan";

/** TLS listener mode for the embedded remote-access server. */
export type RemoteTlsMode = "off" | "self-signed" | "custom";


export type RemoteStatus = "stopped" | "starting" | "listening" | "error";

/**
 * The embedded remote-access server's settings and live status (issue #37). Pushed like
 * AppUpdateState/OmpUpdateState rather than folded into BackendState: the token has no business
 * riding a broadcast every rpc tab re-renders on.
 */
export interface RemoteState {
  status: RemoteStatus;
  enabled: boolean;
  bind: RemoteBind;
  port: number;
  /** TLS mode for the remote-access listener. Optional for older servers. */
  tlsMode?: RemoteTlsMode;
  /** SPKI SHA-256 fingerprint (`sha256:<base64url>`) when listening over TLS; null otherwise. */
  tlsFingerprint?: string | null;
  /** Whether mDNS LAN advertisement is enabled when bound to LAN. */
  advertiseLan?: boolean;
  /** Optional owner-configured HTTPS/HTTP base origin used for Multiplayer invite links. */
  publicOrigin?: string | null;
  /** The bearer token in the clear — fallback credential; settings page reveals, copies, QRs it. */
  token: string;
  /** True once the user has set a sign-in password; primary pairing URLs then omit the token. */
  hasPassword: boolean;
  /** Primary pairing URLs: bare when hasPassword, token-bearing otherwise. Empty unless listening. */
  urls: string[];
  /** Token-bearing pairing URLs (fallback). Empty unless listening. */
  tokenUrls: string[];
  /** True if the entry file was absent when this server started; HTTP availability is checked per request. */
  webBundleMissing: boolean;
  error: string | null;
}

/** Where a joined remote instance's connection stands (issue #416). */
export type RemoteInstanceStatus =
  | "connecting"
  | "joined"
  | "unreachable"
  | "needs-sign-in"
  | "self"
  | "incompatible";

export interface RemoteInstanceTlsHint {
  kind: "https-required" | "tls-untrusted" | "tls-mismatch";
  /** Suggested HTTPS origin when `kind === "https-required"`. */
  suggestedUrl?: string;
  /** Observed remote SPKI SHA-256 fingerprint, or null when unavailable. */
  observedFingerprint: string | null;
}

export interface RemoteInstanceTlsProbeResult {
  origin: string;
  fingerprint: string;
  subject: string;
  issuer: string;
  validFrom: string | null;
  validTo: string | null;
  selfSigned: boolean;
}

/**
 * One joined omp-ui instance as the renderer sees it. Carries the remote's own
 * `projects` verbatim (its owned sessions, live and hibernated) and its own
 * favorite model list (issue #440); never its credential, never its
 * `remoteInstances`, and never any of its other app state (settings,
 * providers, updates, diagnostics).
 */
export interface RemoteInstanceSummary extends AgentAvailability {
  id: string;
  nickname: string;
  /** Normalized origin, e.g. `http://box-a.tailnet:4677`. */
  url: string;
  status: RemoteInstanceStatus;
  /** Pinned TLS SPKI fingerprint (`sha256:<base64url>`) for TOFU verification, if any. */
  tlsFingerprint?: string | null;
  /** Structured TLS recovery hint when status is needs-sign-in due to a TLS error. */
  tlsHint?: RemoteInstanceTlsHint | null;
  /** Last connection or handshake failure; null while healthy. */
  error: string | null;
  /** The remote's omp-ui version from `instance:identity`; null until joined. */
  version: string | null;
  projects: ProjectGroup[];
  /** Ephemeral fleet sessions running on the remote instance without polluting `projects`. */
  ephemeralSessions?: SessionSummary[];
  /** The remote's own favorite model list (issue #440); [] until adopted. */
  modelFavorites: string[];
  /** Whether Settings → Routines is enabled on this host (omitted by older servers). */
  routinesEnabled?: boolean;
  /** Whether experimental /swarm orchestration is enabled on this host (omitted by older servers). */
  swarmEnabled?: boolean;
  /** Global per-role default models for /swarm on this remote host (omitted by older servers). */
  swarmModels?: SwarmRoleModels;
  /** Compact swarm summaries owned by this remote host (omitted by older servers). */
  swarms?: SwarmSummary[];
  /** Globally disabled MCP server names on this remote host (omitted by older servers). */
  mcpDisabled?: string[];
  /** Host-global host-tool switches on this remote host (omitted by older servers). */
  renderUiAgentAccess?: boolean;
  renderHtmlAgentAccess?: boolean;
  sessionToolsAgentAccess?: boolean;
  projectToolsAgentAccess?: boolean;
  /** Tab ids returned by proxied `session:spawn` not yet adopted into `projects`. */
  provisionalTabIds?: string[];
}

/** Answer to `instance:identity`; lets a joiner detect itself and version skew. */
export interface InstanceIdentity {
  instanceId: string;
  version: string;
}

/**
 * One saved session as a reference for another session's prompt (issue #984),
 * resolved by `session:reference` on the host that owns it: `machine` is that
 * host's name and `path` its absolute transcript path there, valid only on it.
 */
export interface SessionReference {
  sessionId: string;
  title: string;
  machine: string;
  path: string;
}

/** What the user types to join or edit an instance. The secret never comes back. */
export interface RemoteInstanceInput {
  url: string;
  /** "" → default nickname (URL host). */
  nickname: string;
  secret:
    | { kind: "password"; value: string }
    | { kind: "token"; value: string }
    | { kind: "pair"; value: string };
  /** When pairing via one-time code, optionally offer a return pairing invite for mutual join. */
  mutualJoin?: boolean;
  /** Optional TOFU TLS SPKI fingerprint (`sha256:<base64url>`) for self-signed HTTPS hosts. */
  tlsFingerprint?: string | null;
}

export interface RemoteInstancePatch {
  nickname?: string;
  url?: string;
  secret?: RemoteInstanceInput["secret"];
  tlsFingerprint?: string | null;
}

/**
 * Where a provider credential's effective value comes from, highest priority
 * first (see core/provider-keys.ts). `dotenv` is report-only: omp loads project
 * `.env` files itself, so omp-ui never injects those.
 */
export type ProviderKeySource = "stored" | "environment" | "login-shell" | "dotenv" | "none";

/**
 * One provider row on the settings page. Carries no key material: `masked` is
 * the last four characters behind a fixed mask, computed in the main process.
 */
export interface ProviderKeyStatus {
  /** omp's provider id where one exists, else a stable slug (see PROVIDER_KEY_SPECS). */
  id: string;
  label: string;
  group: "models" | "search";
  /** The variable a value typed into this row is written to. */
  env: string;
  /** The variable actually supplying the value — an alternate when the primary is unset. */
  activeEnv: string;
  source: ProviderKeySource;
  /** Null when no source supplies this credential. */
  masked: string | null;
  hint: string | null;
  /** ISO date the provider's service stops, when omp announced one (#1596).
   *  The row is still listed so a stored key reads as retired rather than
   *  functional; once the date passes, no key here can authenticate. */
  sunsetAt: string | null;
  /** True when a stored value is overriding an inherited one for the same variable. */
  shadowsEnvironment: boolean;
  /** Saved entries that exist but supply no usable decrypted value.
   * Primary variable first, followed by catalogued alternates.
   * Contains names only: no ciphertext, plaintext, or raw cipher error.
   */
  unreadableStoredEnvs: string[];
}

/** The providers page's whole payload: rows plus how securely they can be stored. */
export interface ProviderKeysSnapshot {
  providers: ProviderKeyStatus[];
  /** False when the OS offers no credential store; writes are refused. */
  encryptionAvailable: boolean;
  /** safeStorage's backend label, shown so the user knows what protects the file. */
  backend: string;
  /** Provider ids omp reads from models.yml in the agent dir (issue #814).
   *  Ids only: file paths, baseUrls, and key material never cross here. */
  configFileProviders: string[];
}

/** One dictation model row discovered from omp's STT catalog (issue #647). */
export interface SttModelOption {
  /** omp selector, e.g. "openrouter/openai/whisper-large-v3-turbo". */
  selector: string;
  /** omp's provider group id: "openrouter" | "openai" | "local" | … */
  provider: string;
  name: string;
  /** omp-ui can reach this one's endpoint with a credential it holds. */
  callable: boolean;
}

export type { NotificationCue } from "./notification-cue";

/** The dictation-model picker's whole payload (issue #647). */
export interface SttModelSnapshot {
  models: SttModelOption[];
  /** False when the omp probe failed; `models` then holds just the stored value. */
  discovered: boolean;
  error: string | null;
}

/** Which OS default a device pick drives: the capture source or the playback sink (issue #857). */
export type AudioDeviceRole = "input" | "output";

/** One card-level audio device for the input/output device pickers (issue #857). */
export interface AudioDeviceEntry {
  /** Card-level label (pactl `device.description`); the registry value and the picker id. */
  id: string;
  /** True when this card owns the OS default source (input-list chip). */
  isDefaultInput: boolean;
  /** True when this card owns the OS default sink (output-list chip). */
  isDefaultOutput: boolean;
  hasInput: boolean;
  hasOutput: boolean;
}

/** The audio-device picker's whole payload; `supported` false => pactl absent (issue #857). */
export interface AudioDevicesSnapshot {
  /** Sorted by id; monitor nodes excluded. */
  devices: AudioDeviceEntry[];
  /** The stored input choice, echoed for the picker; null = OS default. */
  currentInput: string | null;
  /** The stored output choice, echoed for the picker; null = OS default. */
  currentOutput: string | null;
  /** False when pactl is absent or the platform is unsupported. */
  supported: boolean;
  error: string | null;
}

/** One `omp models --kind judge` row for the judge role picker (issue #669). */
export interface JudgeModelOption {
  /** omp selector, e.g. "openrouter/typesafe/jev-1.13"; stored verbatim. */
  selector: string;
  name: string;
}

/** The judge-role picker's whole payload; `discovered` false => probe failed. */
export interface JudgeModelSnapshot {
  models: JudgeModelOption[];
  discovered: boolean;
  error: string | null;
}

/** One `omp models --kind tts` row for the speech role picker (issue #1816). */
export interface TtsModelOption {
  /** omp selector, e.g. "xiaomi/mimo-v2.5-tts"; stored verbatim. */
  selector: string;
  name: string;
}

/** The speech-role picker's whole payload; `discovered` false => probe failed. */
export interface TtsModelSnapshot {
  models: TtsModelOption[];
  discovered: boolean;
  error: string | null;
}

/** One hosted Stencil media model option from `omp models stencil --kind all --json` (#1991). */
export interface MediaCatalogOption {
  selector: string;
  name: string;
  kind: string;
}

/** Hosted media model catalog snapshot; `discovered` false => probe failed. */
export interface MediaCatalogSnapshot {
  models: MediaCatalogOption[];
  discovered: boolean;
  error: string | null;
}

/** Upstream omp v19.8.1 pricing status for a catalog/RPC model row (#1825). */
export type ModelPricingStatus = "fixed" | "free" | "included" | "variable" | "unknown";

/**
 * One picker-ready chat model (issue #774), shaped to be ModelInfo-compatible
 * so ModelPalette renders it with no translation layer.
 */
export interface CatalogModelOption {
  provider: string;
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: string[];
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  pricingStatus?: Exclude<ModelPricingStatus, "fixed">;
  thinking?: { efforts?: string[] };
  compat?: { supportsObfuscationOptOut: boolean };
}

/** Exact per-model Responses compatibility override state in `models.yml` / `models.yaml` (#2006). */
export interface ModelCompatState {
  provider: string;
  id: string;
  value: boolean | null;
  revision: string;
  file: "models.yml" | "models.yaml";
}

/** The resume-recovery picker's whole payload; `discovered` false => probe failed. */
export interface ModelCatalogSnapshot {
  models: CatalogModelOption[];
  discovered: boolean;
  error: string | null;
}

/** One dictation round trip: bare base64 WAV → provider transcript (issue #647). */
export interface SttTranscribeRequest {
  /** Bare base64 (no data-URI prefix) of a 16 kHz mono PCM16 WAV. */
  audioBase64: string;
  /** ISO-639-1 hint; null lets the provider auto-detect. */
  language: string | null;
}

export interface SttTranscribeResult {
  text: string;
}

/** One stored credential omp's `logout` verb can remove, from `get_logout_accounts`. */
export interface ProviderCredential {
  credentialId: number;
  /** The storage provider id; differs from the row's providerId for a login alias (issue #779). */
  provider: string;
  label: string;
  detail: string;
  type: "oauth" | "api_key";
  active: boolean;
}

/** One subscription row on the providers page. `credentials` are omp's own identity strings, never tokens. */
export interface ProviderOAuthStatus {
  id: string;
  providerId: string;
  label: string;
  hint: string;
  credentials: ProviderCredential[];
  /** True when the installed omp predates get_logout_accounts: status unknown, never "not signed in". */
  accountsUnsupported: boolean;
  /**
   * True when the installed omp answers this provider's account-risk warning
   * only in a terminal: the row offers `omp login <providerId>` instead of an
   * RPC sign-in that cannot be completed. On omp ≥ 18.22.1 (upstream #19527)
   * the prompt is answerable over RPC, so risk rows never publish this and
   * sign in like any other provider (issue #1197).
   */
  requiresTerminalLogin?: boolean;
}

export interface ProviderSignOutResult {
  rows: ProviderOAuthStatus[];
  /** omp's description of auth that still applies after the removal; null when nothing remains. */
  remainingSource: string | null;
  /** Why the provider could not confirm revocation (omp ≥ 19.4.1, upstream #16686); the
   *  credential is removed regardless. Null on older omp and on a clean provider sign-out. */
  signOutError: string | null;
}

export type ProviderOAuthPhase = "idle" | "starting" | "browser" | "input" | "done" | "error";

/**
 * The one app-wide subscription sign-in flow (see core/provider-oauth.ts).
 * `url` persists from the browser phase into `input`, so the page can keep
 * offering the link while asking for the pasted redirect URL.
 */
export interface ProviderOAuthState {
  providerId: string | null;
  phase: ProviderOAuthPhase;
  url: string | null;
  instructions: string | null;
  prompt: { title: string; placeholder: string | null } | null;
  error: string | null;
}
/**
 * Mnemopi memory overview (issue #206). Read straight off the SQLite banks by
 * the main process (see core/memory-store.ts) — omp exposes no runtime surface
 * for memory, so Settings → Memory reports the banks omp itself persisted.
 */
export type MemoryBackendKind = "off" | "local" | "hindsight" | "mnemopi" | "sharpshooter";
/** omp's `mnemopi.scoping` setting; unrecognised values fall back to "per-project". */
export type MemoryScoping = "global" | "per-project" | "per-project-tagged";

/** One bank's on-disk facts for the overview header. */
export interface MemoryBankInfo {
  bank: string;
  dbPath: string;
  exists: boolean;
  sizeBytes: number;
  workingCount: number;
  episodicCount: number;
  /** MAX(created_at) across both stores; null for an empty or missing bank. */
  lastWrite: string | null;
}

/** Resolved memory situation for a project (see readMemoryOverview). Never rejects. */
export interface MemoryOverview {
  backend: MemoryBackendKind;
  scoping: MemoryScoping;
  /**
   * omp's effective hindsight global-scope gate (omp 18.16.0, issue #1033).
   * Null when the backend is NOT hindsight — mnemopi has its own scoping
   * story, off/local have no scope to grant. When it IS hindsight: the
   * effective gate upstream applies to `scope:"global"` retain/learn —
   * `hindsight.globalScope` on AND the effective `hindsight.scoping` honors
   * global ("global" or "per-project-tagged"; absent keys mean omp's own
   * defaults, false / per-project-tagged). Honest even on binaries predating
   * the key: it does not exist there, so global scope is off, not unknown.
   */
  hindsightGlobalScope: boolean | null;
  baseDir: string;
  global: MemoryBankInfo;
  /** Null when scoping is "global" or no project bank was discovered. */
  project: MemoryBankInfo | null;
  /** Any resolution failure lands here instead of throwing. */
  error: string | null;
}

/** The intended OMP writer target, including before the database exists. */
export interface StatsSourceInfo {
  profile: string | null;
  databasePath: string;
  sessionsRoot: string;
  archiveRoot: string;
}

export interface StatsQuery {
  rangeDays: 7 | 30 | null;
  projectKey: string | null;
  provider: string | null;
  model: { provider: string; id: string } | null;
  agentType: string | null;
}

export type StatsSyncMode = "if-stale" | "force";
export type StatsSyncPhase = "running" | "stopping" | "succeeded" | "failed" | "cancelled";
export interface StatsSyncRun {
  id: string;
  phase: StatsSyncPhase;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  exitCode: number | null;
}
export interface StatsSyncState {
  source: StatsSourceInfo | null;
  sourceError: string | null;
  run: StatsSyncRun | null;
  lastSuccessfulSyncAt: number | null;
}

export type StatsProjectIdentity =
  | { key: string; kind: "project"; path: string; name: string }
  | { key: string; kind: "unregistered"; cwd: string }
  | { key: "chat"; kind: "chat" }
  | { key: "unattributed"; kind: "unattributed" };

export interface StatsToolRow {
  name: string;
  calls: number;
  completed: number;
  errors: number;
  noRecordedOutcome: number;
  errorRate: number | null;
}

export interface StatsAgentRow {
  agentType: string;
  requests: number;
  totalTokens: number;
  cost: number;
  toolCalls: number | null;
}

export interface StatsCoverage {
  latestRequestAt: number | null;
  indexedFiles: number | null;
  sourceRootMismatch: boolean;
  ownedSessionsRoot: string;
  archiveOnlyFiles: number | null;
  warnings: ("tools-unavailable" | "tool-outcomes-unavailable" | "indexed-files-unavailable" | "archive-coverage-unknown")[];
}

export type StatsDataState = "ready" | "missing" | "invalid-source" | "incompatible" | "locked" | "corrupt" | "error";

/** One cross-session total over omp's stats.db (ADR-0037, issue #668). */
export interface StatsTotals {
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  premiumRequests: number;
  cost: number;
  unpricedRequests: number;
  /** Epoch ms of the first/last recorded request; null when the range is empty. */
  firstTs: number | null;
  lastTs: number | null;
  /** Null means the database has no tool-call capability. */
  toolCalls: number | null;
}

/** One UTC-day aggregate point for the Stats view's bars. */
export interface StatsDayPoint {
  ts: number;
  requests: number;
  failed: number;
  totalTokens: number;
  cost: number;
}

/** Per-model usage inside a Stats range, requests-descending by default. */
export interface StatsModelRow {
  model: string;
  provider: string;
  requests: number;
  failed: number;
  totalTokens: number;
  premiumRequests: number;
  cost: number;
}

/** Canonically attributed selected-window usage. */
export interface StatsProjectRow {
  identity: StatsProjectIdentity;
  requests: number;
  totalTokens: number;
  cost: number;
  toolCalls: number | null;
}

/** One stored source transcript's selected-window usage. */
export interface StatsSessionRow {
  sessionFile: string;
  title: string | null;
  identity: StatsProjectIdentity;
  requests: number;
  startedAt: number;
  endedAt: number;
  totalTokens: number;
  cost: number;
  unpricedRequests: number;
  models: string[];
  toolCalls: number | null;
}

/** One consistent read-only database snapshot, independent of collection state. */
export interface StatsOverview {
  query: StatsQuery;
  snapshotAt: number;
  source: StatsSourceInfo | null;
  databasePresent: boolean;
  dataState: StatsDataState;
  capabilities: { tools: boolean; toolOutcomes: boolean; agentTypes: boolean };
  facets: {
    projects: StatsProjectIdentity[];
    providers: string[];
    models: { provider: string; id: string }[];
    agentTypes: string[];
  };
  coverage: StatsCoverage;
  dbPath: string | null;
  /** Foreign/corrupt/locked file — a state, not a rejection (ADR-0017). */
  error: string | null;
  /** False when the hourly rollup tables are absent or stale-versioned: raw scans. */
  rollups: boolean;
  totals: StatsTotals;
  days: StatsDayPoint[];
  models: StatsModelRow[];
  projects: StatsProjectRow[];
  sessions: StatsSessionRow[];
  tools: StatsToolRow[];
  agents: StatsAgentRow[];
}

/** One file inside a diagnostics bundle section (issue #413). */
export interface DiagnosticsSectionFile {
  name: string;
  sizeBytes: number;
}

/** One exportable section of the diagnostic bundle. */
export interface DiagnosticsSection {
  id:
    | "manifest"
    | "versions"
    | "platform"
    | "settings"
    | "registry"
    | "git"
    | "lineages"
    | "extensions"
    | "logs"
    | "breadcrumbs"
    | "window-state"
    | "browser-pane"
    | "knowledge-vault"
    | "routines"
    | "transcripts";
  /** Stable zip prefix this section writes under, e.g. "logs/". */
  prefix: string;
  included: boolean;
  files: DiagnosticsSectionFile[];
  totalBytes: number;
}

/** One browser pane's host-side counters for the diagnostics bundle (#519); URLs reduced to origin. */
export interface BrowserPaneDiagnostics {
  tabId: string;
  pageAlive: boolean;
  subscribers: number;
  cdpClients: number;
  agentState: BrowserPaneAgentState;
  urlOrigin: string | null;
  frame: { width: number; height: number; dsf: number } | null;
  /** The page's zoom, which is its rasterization scale (page dpr / app zoom, clamped); every frame header carries it. */
  targetDsf: number;
  fps: number;
  lastFrameProcessMs: number | null;
  bridgePort: number | null;
  partition: "persist:browser-pane";
  lastError: string | null;
}

/** One device pane's host-side counters for the diagnostics bundle (#1006); the serial is the only device identifier. */
export interface DevicePaneDiagnostics {
  tabId: string;
  serial: string | null;
  phase: DevicePaneState["phase"];
  subscribers: number;
  framesEncoded: number;
  framesCoalesced: number;
  /** Decode + swap + JPEG for the most recent frame, in ms. */
  lastEncodeMs: number | null;
  maxEncodeMs: number | null;
}

/** Knowledge vault registry and detection for the diagnostics bundle; folder paths never included (#758). */
export interface KnowledgeVaultDiagnostics {
  vaults: Array<{ name: string; homeFolder: string; allowWritesOutsideHome: boolean; isDefault: boolean;
                  status: VaultRowStatus; inObsidianList: boolean }>;
  obsidianListFound: boolean;
  cliRegistered: boolean;
  uriHandler: boolean;
  /** Per live tab, per vault action, calls answered since spawn. F1 always sends {}; F2 fills it. */
  calls: Record<string, Partial<Record<VaultAction, number>>>;
}

/**
 * Routines counts for the diagnostics bundle (ADR-0100 §14): settings flags and
 * counts only — never routine names, instructions, tool keys, or run rows.
 */
export interface RoutinesDiagnostics {
  enabled: boolean;
  warnCostUsd: number;
  maxCostUsd: number;
  routineCount: number;
  enabledCount: number;
  activeRunTabId: string | null;
  activeRunTabIds?: string[];
  waitingApprovalCount: number;
  recentOutcomeCounts: Record<"running" | "waiting-approval" | "on-time" | "late" | "skipped" | "failed", number>;
}

/** What an export would contain, computed without reading file bodies. */
export interface DiagnosticsPreview {
  sections: DiagnosticsSection[];
  totalBytes: number;
  warnings: string[];
}

/** Export request: transcript opt-in plus an optional absolute destination. */
export interface DiagnosticsExportRequest {
  includeTranscripts: boolean;
  destinationPath: string | null;
}

/** The written bundle: path, size, and any degradation warnings. */
export interface DiagnosticsExportResult {
  path: string;
  totalBytes: number;
  warnings: string[];
}

/** One `omp anonymize` (anonymize) outcome: the written dir, or omp's refusal. */
export type AnonymizeSessionResult =
  | { ok: true; path: string; message: null }
  | { ok: false; path: null; message: string };

/** One `session:pack-start` (issue #888): the staged bundle id and size, or a
 *  refusal. `missingBlobs` counts transcript references GC already pruned —
 *  those images will not load after unpack (warn, never block). */
export type PackStartResult =
  | { ok: true; packId: string; sizeBytes: number; missingBlobs: number; message: null }
  | { ok: false; packId: null; sizeBytes: 0; missingBlobs: 0; message: string };

/** One `session:ingest-finish` (issue #888): the registered target row's
 *  tabId, or omp's / the relocation's failure message. */
export type IngestFinishResult = { ok: true; tabId: string } | { ok: false; tabId: null; message: string };

/** A credential-carry outcome (issue #888): counts/paths only — the bundle
 *  bytes never ride in a result value (ADR-0028 credential discipline). The ok
 *  arm's message is non-null only for reported no-ops ("cancelled"). */
export type AuthCarryResult = { ok: true; message: string | null } | { ok: false; message: string };

export type { OmpBackend } from "./backend-channels";

// The Council roster shapes (ADR-0088), re-exported for the renderer's
// type-only import (ADR-0002); erased at compile time.
export type {
  CouncilDocument,
  CouncilMember,
  CouncilRosterView,
  CouncilWriteRequest,
  EffectiveCouncilMember,
} from "./council-config";
export type {
  CouncilInitializationStage,
  CouncilInitializationFailure,
  CouncilBridgeState,
  SessionCouncilStatus,
  CouncilRosterSnapshot,
  CouncilRosterSnapshotEntry,
} from "./council-roster-snapshot";
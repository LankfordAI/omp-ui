import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  hydrateSessionFile,
  parseModelRole,
  resolveSessionLocation,
  resolveSubagentOverlayEntries,
  rebindSessionCwd,
  unarchiveSession,
  type CouncilDocument,
  type CouncilInitializationFailure,
  type CouncilInitializationStage,
  type CouncilRosterSnapshot,
  createCouncilRosterSnapshot,
  councilExtensionDir,
  councilOverlayPath,
  councilRosterSnapshotPath,
  removeLineageArtifact,
  resolveCouncilRoster,
  readOmpCompactionMethods,
  type OmpCompactionMethods,
  getOmpAgentDir,
  readOmpGoalContinuationModes,
  rpcGoalContinuationModes,
  type OwnedSessionRecord,
  writeApprovalOverlay,
  writeApprovalBridgeExtension,
  writeAdvisorOverlay,
  writeAutoresearchExtension,
  writeStandingGuidanceExtension,
  writeAdvisorStatsExtension,
  writeCapabilitiesExtension,
  writeCompactionMethodOverlay,
  readInstalledOmpVersionCached,
  readLayeredConfigScalar,
  readLayeredConfigLists,
  supportsOutReplies,
  writeCapabilityOverridesOverlay,
  type ResolvedSkillOverrides,
  writeGoalContinuationOverlay,
  writeDefaultModelOverlay,
  writeAskContextExtension,
  writeCarryoverContextExtension,
  writeMcpStatusExtension,
  writeGitGuardOverlay,
  writeIntentTracingOverlay,
  writeVibeExtension,
  writePreciseExtension,
  writeLimitsExtension,
  writeContextBreakdownExtension,
  writeAsyncJobsExtension,
  writeSessionSpendExtension,
  writePlanExtension,
  writeCouncilExtension,
  writeCouncilOverlay,
  writeCouncilRosterSnapshot,
  writeTreeExtension,
  writeSubagentModelOverlay,
  writePrivateGuardExtension,
  writeRoutineGuardExtension,
  writeSpendOverlay,
  writePrivateOverlay,
  writeSideCommandsExtension,
  writeComposerPredictionsExtension,
  writeStepSummariesExtension,
  writeFleetWakeExtension,
  writeChatOverlay,
  writeVaultOverlay,
  writeWorktreeOverlay,
  writeTitleOverlay,
  writeOutRepliesOverlay,
  writeMcpPreferencesOverlay,
  resolveMcpDisabledExtensions,
  mcpDisabledSetKey,
  type ProjectMcpOverrides,
  type Registry,
} from "@omp-ui/core";
import { sharedCanvasApprovalEntries } from "@omp-ui/core/canvas-tools";
import { NO_GATE, type SpawnGate } from "./spawn-gate";

/** Registry inputs the subagent overlay needs (ADR-0031), read synchronously off the registry. */
export interface SubagentSpawnConfig {
  inheritByDefault: boolean;
  roster: readonly string[];
}

/** Registry inputs the MCP preferences overlay needs (issue #1567), read synchronously off the registry. */
export interface McpSpawnPreferences {
  globalDisabled: readonly string[];
  projectOverrides: ProjectMcpOverrides | null;
}

/** Reads the effective global + project MCP preferences for one spawn or probe. */
export function mcpSpawnPreferencesFor(
  registry: Pick<Registry, "getSetting" | "projects">,
  projectCwd: string,
  isChat: boolean,
): McpSpawnPreferences {
  return {
    globalDisabled: registry.getSetting("mcpDisabled"),
    projectOverrides: isChat
      ? null
      : (registry.projects.find((p) => p.path === projectCwd)?.mcpOverrides ?? null),
  };
}

/**
 * Computes the canonical disabled-MCP key for a spawn's launch cwd and
 * preferences. `ompVersion` decides the config-layer semantics the launched
 * binary will apply (#1688); null reads as pre-union (older or unknown).
 */
export function computeMcpDisabledKeyForSpawn(
  launchCwd: string | null,
  mcpPrefs?: McpSpawnPreferences,
  ompVersion: string | null = null,
): string {
  const res = resolveMcpDisabledExtensions(
    launchCwd,
    mcpPrefs?.globalDisabled ?? [],
    mcpPrefs?.projectOverrides ?? null,
    undefined,
    ompVersion,
  );
  return res.ok ? mcpDisabledSetKey(res.effectiveDisabledMcp) : "";
}

/** Glob metacharacters a skill name must not contain to be exceptionable. */
const GLOB_META = /[*?[\]{}!]/;

/**
 * Merges the session's skill overrides into the complete arrays the overlay
 * must carry (issue #1431). omp filters skills at discovery with
 * `skills.ignoredSkills` globs (drop) and `skills.includeSkills` globs
 * (admit-only-when-set), and an overlay replaces the whole value — so the
 * merge reads every layer, not a delta:
 *
 * - any unreadable/unparsable layer → null + warn (fail closed: the session
 *   boots with config defaults rather than a partially merged list);
 * - global ∪ project ignores, minus names the session sets true, plus names
 *   it sets false (as exact globs — a bare literal name is already exact);
 * - includeSkills touched only when it is already non-empty at some layer:
 *   the session's true-names join the merged include array;
 * - null when nothing anywhere contributed (no key written).
 *
 * `launchCwd` is the cwd omp actually launches in — a worktree session's
 * checkout, not the bare projectCwd (plan §2.4 council fix).
 */
export function resolveSkillOverrides(
  record: OwnedSessionRecord,
  launchCwd: string | null,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedSkillOverrides | null {
  const overrides = record.capabilityOverrides;
  if (overrides === null) return null;
  const sessionSkills = overrides.skills;
  const hasFalseNames = Object.values(sessionSkills).includes(false);
  const hasTrueNames = Object.values(sessionSkills).includes(true);
  for (const name of Object.keys(sessionSkills)) {
    if (GLOB_META.test(name)) {
      console.warn(
        `[capabilities] tab ${record.tabId} cannot override skill ${JSON.stringify(name)}: ` +
          "the name contains glob metacharacters and cannot be expressed as an exact ignore glob",
      );
      return null;
    }
  }
  if (!hasFalseNames && !hasTrueNames) return null;
  const read = readLayeredConfigLists(launchCwd, "skills", "ignoredSkills", env);
  if (read.anyError) {
    console.warn(
      `[capabilities] tab ${record.tabId} could not read every skills.ignoredSkills layer; ` +
        "the session boots with omp's own config instead of a partial merge",
    );
    return null;
  }
  let contributed = hasFalseNames;
  // Later layers win; union with exact-name dedup (case-insensitive like
  // omp's glob matching is not — keep exact strings).
  const ignored = new Set<string>();
  for (const layer of read.layers) {
    if (layer.value === undefined || layer.value === null) continue;
    contributed = true;
    for (const pattern of layer.value) ignored.add(pattern);
  }
  // A true-name rescues a literal ignore entry; a wildcard ignore entry that
  // matches the name cannot be exceptioned by omp's glob filter, so it stays.
  for (const [name, present] of Object.entries(sessionSkills)) {
    if (present === true) ignored.delete(name);
    if (present === false) ignored.add(name);
  }
  let includeSkills: string[] = [];
  if (hasTrueNames) {
    const includeRead = readLayeredConfigLists(launchCwd, "skills", "includeSkills", env);
    if (includeRead.anyError) {
      console.warn(
        `[capabilities] tab ${record.tabId} could not read every skills.includeSkills layer; ` +
          "the session boots with omp's own config instead of a partial merge",
      );
      return null;
    }
    const includeNonEmpty = includeRead.layers.some(
      (layer) => layer.value !== undefined && layer.value !== null && layer.value.length > 0,
    );
    if (includeNonEmpty) {
      const include = new Set<string>();
      for (const layer of includeRead.layers) {
        if (layer.value === undefined || layer.value === null) continue;
        for (const pattern of layer.value) include.add(pattern);
      }
      for (const [name, present] of Object.entries(sessionSkills)) {
        if (present === true) include.add(name);
      }
      includeSkills = [...include];
    }
  }
  if (!contributed && includeSkills.length === 0) return null;
  return { ignoredSkills: [...ignored].sort(), includeSkills: [...includeSkills].sort() };
}

/**
 * Writes the capability-overrides overlay beside the other spawn overlays.
 * Null resolved = remove any stale artifact (the record has no skill
 * overrides, or a read failed closed).
 */
function writeResolvedSkillOverlay(
  record: OwnedSessionRecord,
  absLineageDir: string,
  launchCwd: string | null,
): string | null {
  return writeCapabilityOverridesOverlay(absLineageDir, resolveSkillOverrides(record, launchCwd));
}

/**
 * The session's default-model overlay (#881): the gate's pin, else the
 * record's model/thinking tuple. Shared by every spawn and by the in-place
 * rewrite on a live model change, so both emit the same file.
 */
export function writeSessionModelOverlay(
  record: OwnedSessionRecord,
  absLineageDir: string,
  gate: SpawnGate = NO_GATE,
): string {
  // The gate pins every launch, resume included; otherwise the record's own pin,
  // unchanged. A gated level comes from the selector alone — a run that wants the
  // record's thinking level asks omp for it, so record.thinkingLevel is not consulted.
  // omp's automatic selector is never a `:level` suffix — an auto pin (record or
  // gate) strips the level here and rides the `defaultThinkingLevel` overlay key
  // instead, so no spawn ever composes `${model}:auto`.
  const auto =
    gate.model !== null ? gate.model.level === "auto" : record.thinkingLevel === "auto";
  const pinnedRole =
    gate.model ??
    (record.model === null
      ? null
      : parseModelRole(
          record.thinkingLevel === null || record.thinkingLevel === "auto"
            ? record.model
            : `${record.model}:${record.thinkingLevel}`,
        ));
  const role = auto && pinnedRole !== null ? { model: pinnedRole.model } : pinnedRole;
  return writeDefaultModelOverlay(absLineageDir, role, auto);
}

/** Rewrites spawn overlays from the session record (and any dev/test gate pin) on every launch. */
export function writeSessionOverlays(
  record: OwnedSessionRecord,
  absLineageDir: string,
  gate: SpawnGate = NO_GATE,
  subagents: SubagentSpawnConfig = { inheritByDefault: false, roster: [] },
  mcpPrefs?: McpSpawnPreferences,
  chatToolOverrides: Record<string, boolean> = {},
  ompVersion: string | null = null,
): string[] {
  const overlays: string[] = [];
  // The launch cwd omp actually resolves project-scope config in — a
  // worktree session's checkout, else the project root (issue #1431).
  const launchCwd = record.worktree?.path ?? record.projectCwd;
  const configCwd = record.untrusted === true ? null : launchCwd;
  // Session skill overrides (issue #1431): the merged-arrays overlay. A read
  // that failed closed writes nothing; the artifact dies with the lineage.
  try {
    const overlay = writeResolvedSkillOverlay(record, absLineageDir, configCwd);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[capability-overrides] could not write the overlay:", err);
  }
  // Global/project MCP server preferences (issue #1567): merged `disabledExtensions`
  // overlay. Fails closed when base config is unreadable.
  if (mcpPrefs !== undefined) {
    try {
      const res = writeMcpPreferencesOverlay(
        absLineageDir,
        record.chat || record.untrusted === true ? null : launchCwd,
        mcpPrefs.globalDisabled,
        mcpPrefs.projectOverrides,
        { ompVersion },
      );
      if (res.path !== null) overlays.push(res.path);
    } catch (err) {
      console.warn("[mcp-preferences] could not write the overlay:", err);
    }
  }
  // The gate's advisor model wins over the record's; the enabled flag stays the
  // record's, so an advisor test under the gate still tests the advisor.
  const advisorRole =
    gate.advisorModel ?? (record.advisorModel === null ? null : parseModelRole(record.advisorModel));
  try {
    const overlay = writeAdvisorOverlay(absLineageDir, advisorRole, record.advisor);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[advisor] could not write the overlay:", err);
  }
  try {
    overlays.push(writeSessionModelOverlay(record, absLineageDir, gate));
  } catch (err) {
    console.warn("[model] could not write the default-model overlay:", err);
  }
  // The gate needs no subagent case: a gated main model reaches subagents for
  // free through the "*" entries the umbrella and explicit choices resolve to.
  try {
    const overlay = writeSubagentModelOverlay(
      absLineageDir,
      resolveSubagentOverlayEntries(
        record.subagentModels,
        subagents.inheritByDefault,
        subagents.roster,
      ),
    );
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[subagents] could not write the overlay:", err);
  }
  try {
    overlays.push(writeWorktreeOverlay(absLineageDir));
  } catch (err) {
    console.warn("[worktree] could not write the overlay:", err);
  }
  try {
    overlays.push(writeTitleOverlay(absLineageDir));
  } catch (err) {
    console.warn("[title] could not write the overlay:", err);
  }
  try {
    const overlay = writeApprovalOverlay(
      absLineageDir,
      record.approvalMode,
      record.routine?.approvalEntries ?? sharedCanvasApprovalEntries(record.approvalMode),
    );
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[approval] could not write the overlay:", err);
  }
  try {
    const positiveMin = (a: number | null | undefined, b: number | null | undefined): number => {
      const va = typeof a === "number" && Number.isFinite(a) && a > 0 ? a : 0;
      const vb = typeof b === "number" && Number.isFinite(b) && b > 0 ? b : 0;
      if (va > 0 && vb > 0) return Math.min(va, vb);
      return va > 0 ? va : vb;
    };
    const spendWarnUsd = positiveMin(
      record.routine?.warnCostUsd,
      record.sharedLaunch?.warnCostUsd,
    );
    const spendMaxUsd = positiveMin(
      record.routine?.maxCostUsd,
      record.sharedLaunch?.maxCostUsd,
    );
    const overlay = writeSpendOverlay(absLineageDir, spendWarnUsd, spendMaxUsd);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[spend] could not write the overlay:", err);
  }
  try {
    overlays.push(writeVaultOverlay(absLineageDir));
  } catch (err) {
    console.warn("[vault] could not write the overlay:", err);
  }
  // #832: a worktree session runs beside sibling sessions on the shared
  // project checkout, so boot it with omp's destructive-git guard unless the
  // user's own config layers already name bash.gitGuard — an explicit value,
  // either way, is the override and gets restated by omp itself, not by us.
  // omp 18.14 lets the guarded commands run inside the linked worktree itself
  // and saves what they discard on refs/omp/discarded (#973).
  try {
    const configured =
      record.worktree === null
        ? undefined
        : readLayeredConfigScalar(record.untrusted === true ? null : record.projectCwd, "bash", "gitGuard");
    const overlay = writeGitGuardOverlay(
      absLineageDir,
      record.worktree !== null && configured === undefined ? true : null,
    );
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[git-guard] could not write the overlay:", err);
  }
  // A private session (issue #852) boots write-quiet against the memory
  // system: the overlay closes the two config-gated passive channels, and
  // never names the recall switches. Derived from the record every launch.
  try {
    const overlay = writePrivateOverlay(absLineageDir, record.private);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[private] could not write the overlay:", err);
  }
  // A Chat shares omp's global memory bank: a scratch cwd per chat would
  // otherwise mint an empty project bank each time (ADR-0059). The same
  // overlay carries the chat-only tool gates (issue #1579). Derived from the
  // record every launch.
  try {
    const overlay = writeChatOverlay(absLineageDir, record.chat, chatToolOverrides);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[chat] could not write the overlay:", err);
  }
  return overlays;
}

/**
 * The goal probe boots a whole omp process just to read one config value, so
 * memoize it across spawns: the answer only changes when the binary or one of
 * the config layers omp merges for the probe cwd changes. Key on the binary
 * path plus a content hash of those layers (global agent config, the
 * project's `.omp/` config, HOME); any edit — settings UI, CLI, manual —
 * busts the key and the next spawn re-probes. Failures are not cached.
 */
const goalContinuationModesCache = new Map<string, Promise<string[]>>();

/** Content fingerprint of the config layers `goal.continuationModes` resolves from. */
function configFingerprint(projectCwd: string | null): string {
  const files = [
    path.join(getOmpAgentDir(process.env), "config.yml"),
    path.join(getOmpAgentDir(process.env), "config.yaml"),
  ];
  if (projectCwd !== null) {
    files.push(
      path.join(projectCwd, ".omp", "config.yml"),
      path.join(projectCwd, ".omp", "config.yaml"),
    );
  }
  const hash = createHash("sha256");
  hash.update(process.env.HOME ?? "");
  for (const file of files) {
    hash.update("\n");
    try {
      hash.update(fs.readFileSync(file));
    } catch {
      hash.update("<absent>");
    }
  }
  return hash.digest("hex");
}

/** Memoized `readOmpGoalContinuationModes`; same value, same config, no subprocess. */
export function readGoalContinuationModesCached(
  ompPath: string,
  projectCwd: string | null,
): Promise<string[]> {
  const key = `${ompPath}|${projectCwd ?? ""}|${configFingerprint(projectCwd)}`;
  const cached = goalContinuationModesCache.get(key);
  if (cached !== undefined) return cached;
  const probe = readOmpGoalContinuationModes({ ompPath, projectCwd });
  goalContinuationModesCache.set(key, probe);
  probe.catch(() => {
    if (goalContinuationModesCache.get(key) === probe) {
      goalContinuationModesCache.delete(key);
    }
  });
  return probe;
}

/** Test seam: forget every memoized goal probe. */
export function resetGoalContinuationModesCache(): void {
  goalContinuationModesCache.clear();
}

/**
 * Memoized `readOmpCompactionMethods`, same discipline as the goal probe: the
 * answer only changes when the binary or a merged config layer changes. The
 * warm-pool adoption path (issue #908) re-runs the full overlay write on
 * every spawn, so an un-memoized probe here — two full omp subprocesses —
 * would erase most of the boot saving.
 */
const compactionMethodsCache = new Map<string, Promise<OmpCompactionMethods>>();

export function readOmpCompactionMethodsCached(
  ompPath: string,
  projectCwd: string | null,
): Promise<OmpCompactionMethods> {
  const key = `${ompPath}|${projectCwd ?? ""}|${configFingerprint(projectCwd)}`;
  const cached = compactionMethodsCache.get(key);
  if (cached !== undefined) return cached;
  const probe = readOmpCompactionMethods({ ompPath, projectCwd });
  compactionMethodsCache.set(key, probe);
  probe.catch(() => {
    if (compactionMethodsCache.get(key) === probe) {
      compactionMethodsCache.delete(key);
    }
  });
  return probe;
}

/** Test seam: forget every memoized compaction probe. */
export function resetCompactionMethodsCache(): void {
  compactionMethodsCache.clear();
}

export async function writeRpcOverlays(
  record: OwnedSessionRecord,
  absLineageDir: string,
  ompPath: string,
  gate: SpawnGate = NO_GATE,
  subagents: SubagentSpawnConfig = { inheritByDefault: false, roster: [] },
  mcpPrefs?: McpSpawnPreferences,
  chatToolOverrides: Record<string, boolean> = {},
): Promise<string[]> {
  // The MCP preferences overlay reads the base `disabledExtensions` under the
  // layer semantics of the binary being launched (union from 19.4.11 — issue
  // #1688), so the version read leads the sync overlay writes; the same value
  // feeds the out:// pin below and the caller's launched-key computation, all
  // off one memoized read.
  const ompVersion = await readInstalledOmpVersionCached(ompPath);
  const overlays = writeSessionOverlays(
    record,
    absLineageDir,
    gate,
    subagents,
    mcpPrefs,
    chatToolOverrides,
    ompVersion,
  );
  const projectCwd = record.untrusted === true ? null : (record.worktree?.path ?? record.projectCwd);
  // Read concurrently with the compaction probe: omp continues goals only in the
  // modes `goal.continuationModes` lists, and rpc-ui is mode "rpc" (ADR-0046).
  const goalModes = readGoalContinuationModesCached(ompPath, projectCwd).then(
    (configured) => rpcGoalContinuationModes(configured),
    (err: unknown) => {
      console.warn(
        `[goal] tab ${record.tabId} could not read goal.continuationModes; goals will not auto-continue:`,
        err,
      );
      return null;
    },
  );
  await writeCompactionOverlay(record, absLineageDir, ompPath, projectCwd, overlays);
  const modes = await goalModes;
  try {
    const overlay = writeGoalContinuationOverlay(absLineageDir, modes);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[goal] could not write the continuation overlay:", err);
  }
  // #969 / #1751: omp resolves `out.enabled` on only in its own TUI, so an
  // rpc-ui session has out:// refused by tool policy. Pin it on for
  // 18.14 <= omp < 19.6.1 unless the user's config layers name the key — an
  // explicit value either way is theirs. omp 19.6.1 retired out://, so above
  // the gate we pass null and remove any stale omp-ui-out.yml. Terminal tabs
  // never reach here: the TUI defaults it on.
  const outPin =
    supportsOutReplies(ompVersion) &&
    readLayeredConfigScalar(record.untrusted === true ? null : record.projectCwd, "out", "enabled") === undefined;
  try {
    const overlay = writeOutRepliesOverlay(absLineageDir, outPin ? true : null);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[out] could not write the overlay:", err);
  }
  // #1231: omp 19 resolved `tools.intentTracing` off in rpc-ui when no layer
  // names the key, so tool calls reach native cards without their intent and
  // every headline degrades to an argument summary. Pin it on unless the
  // user's config layers name the key (an explicit value either way is
  // theirs) or PI_INTENT_TRACING is exported — the env outranks every layer
  // in omp, so honouring the opt-out here just keeps the lineage honest.
  // Older omp defaults the key on; pinning true there is the status quo.
  const intentPin = readLayeredConfigScalar(record.untrusted === true ? null : record.projectCwd, "tools", "intentTracing") === undefined
    ? process.env.PI_INTENT_TRACING === undefined
    : false;
  try {
    const overlay = writeIntentTracingOverlay(absLineageDir, intentPin ? true : null);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    console.warn("[intent] could not write the overlay:", err);
  }
  return overlays;
}

/** Pins the record's captured compaction method when the installed omp still supports it. */
async function writeCompactionOverlay(
  record: OwnedSessionRecord,
  absLineageDir: string,
  ompPath: string,
  projectCwd: string | null,
  overlays: string[],
): Promise<void> {
  const preferred = record.compactionMethod;
  if (preferred === null) {
    writeCompactionMethodOverlay(absLineageDir, null, []);
    return;
  }
  try {
    const methods = await readOmpCompactionMethodsCached(ompPath, projectCwd);
    if (!methods.supported.includes(preferred)) {
      writeCompactionMethodOverlay(absLineageDir, null, []);
      console.warn(
        `[compaction] tab ${record.tabId} captured unavailable method ${preferred}; using omp configuration`,
      );
      return;
    }
    const overlay = writeCompactionMethodOverlay(absLineageDir, preferred, methods.configuredOrder);
    if (overlay !== null) overlays.push(overlay);
  } catch (err) {
    writeCompactionMethodOverlay(absLineageDir, null, []);
    console.warn(
      `[compaction] tab ${record.tabId} could not apply captured method ${preferred}; using omp configuration:`,
      err,
    );
  }
}

/** The generated `-e` bridges an rpc-ui spawn needs. */
export const RPC_BRIDGE_IDS = [
  "plan",
  "advisorStats",
  "mcpStatus",
  "capabilities",
  "vibe",
  "precise",
  "standingGuidance",
  "autoresearch",
  "limits",
  "contextBreakdown",
  "asyncJobs",
  "sessionSpend",
  "tree",
  "askContext",
  "carryoverContext",
  "privateGuard",
  "routineGuard",
  "sideCommands",
  "composerPredictions",
  "stepSummaries",
  "fleetWake",
  "approval",
] as const;
export type RpcBridgeId = (typeof RPC_BRIDGE_IDS)[number];
export type RpcBridgeWriters = Record<
  RpcBridgeId,
  (lineageDir: string, flags: RpcBridgeFlags) => string
>;

const DEFAULT_RPC_BRIDGE_WRITERS: RpcBridgeWriters = {
  plan: writePlanExtension,
  advisorStats: writeAdvisorStatsExtension,
  mcpStatus: writeMcpStatusExtension,
  capabilities: (dir, flags) => writeCapabilitiesExtension(dir, flags.capabilityOverrideMcpServers ?? []),
  vibe: writeVibeExtension,
  precise: writePreciseExtension,
  standingGuidance: writeStandingGuidanceExtension,
  autoresearch: writeAutoresearchExtension,
  limits: writeLimitsExtension,
  contextBreakdown: (dir, flags) => writeContextBreakdownExtension(dir, flags.ompVersion ?? null),
  asyncJobs: writeAsyncJobsExtension,
  sessionSpend: writeSessionSpendExtension,
  tree: writeTreeExtension,
  askContext: writeAskContextExtension,
  carryoverContext: writeCarryoverContextExtension,
  privateGuard: writePrivateGuardExtension,
  routineGuard: (dir, flags) => writeRoutineGuardExtension(dir, flags.routineDeniedBuiltins ?? []),
  sideCommands: writeSideCommandsExtension,
  composerPredictions: writeComposerPredictionsExtension,
  stepSummaries: writeStepSummariesExtension,
  fleetWake: writeFleetWakeExtension,
  approval: writeApprovalBridgeExtension,
};

/** The per-spawn bridge gates (#1052); mirrors the registry flags that arm bridges. */
export interface RpcBridgeFlags {
  autoresearchEnabled: boolean;
  routineDeniedBuiltins?: readonly string[];
  /** The record's MCP false-names (issue #1431); the capabilities bridge bakes them in as its spawn-time mask literal. */
  capabilityOverrideMcpServers?: readonly string[];
  /** omp ≥ 19.8.3: native plan mode replaces the plan bridge. */
  nativePlan?: boolean;
  /** Host binary version, baked into bridges whose extension context lacks ompVersion. */
  ompVersion?: string | null;
}

const RPC_BRIDGES: ReadonlyArray<{
  id: RpcBridgeId;
  logId: string;
  warning: string;
  enabled: (flags: RpcBridgeFlags) => boolean;
}> = [
  { id: "plan", logId: "plan", warning: "plan", enabled: (flags) => !flags.nativePlan },
  { id: "advisorStats", logId: "advisor", warning: "advisor-stats", enabled: () => true },
  { id: "mcpStatus", logId: "mcp", warning: "MCP-status", enabled: () => true },
  { id: "capabilities", logId: "capabilities", warning: "capabilities", enabled: () => true },
  { id: "vibe", logId: "vibe", warning: "vibe", enabled: () => true },
  { id: "precise", logId: "precise", warning: "precise", enabled: () => true },
  { id: "standingGuidance", logId: "standing-guidance", warning: "standing-guidance", enabled: () => true },
  { id: "autoresearch", logId: "autoresearch", warning: "autoresearch", enabled: (f) => f.autoresearchEnabled },
  { id: "limits", logId: "limits", warning: "limits", enabled: () => true },
  { id: "contextBreakdown", logId: "breakdown", warning: "context-breakdown", enabled: () => true },
  { id: "asyncJobs", logId: "async-jobs", warning: "background-jobs", enabled: () => true },
  { id: "sessionSpend", logId: "spend", warning: "session-spend", enabled: () => true },
  { id: "tree", logId: "tree", warning: "tree", enabled: () => true },
  { id: "askContext", logId: "ask", warning: "ask-context", enabled: () => true },
  { id: "carryoverContext", logId: "carryover", warning: "carryover-context", enabled: () => true },
  { id: "privateGuard", logId: "private", warning: "private-guard", enabled: () => true },
  {
    id: "routineGuard",
    logId: "routine",
    warning: "routine-guard",
    enabled: (f) => (f.routineDeniedBuiltins?.length ?? 0) > 0,
  },
  { id: "sideCommands", logId: "side-commands", warning: "side-commands", enabled: () => true },
  { id: "composerPredictions", logId: "composer-predictions", warning: "composer-predictions", enabled: () => true },
  { id: "stepSummaries", logId: "step-summaries", warning: "step-summaries", enabled: () => true },
  { id: "fleetWake", logId: "fleet-wake", warning: "fleet-wake", enabled: () => true },
  { id: "approval", logId: "approval", warning: "approval-bridge", enabled: () => true },
];
export interface RpcExtensionWriteResult {
  paths: string[];
  loaded: Record<RpcBridgeId, boolean>;
}

export function writeRpcExtensions(
  absLineageDir: string,
  flags: RpcBridgeFlags,
  writers: RpcBridgeWriters = DEFAULT_RPC_BRIDGE_WRITERS,
): RpcExtensionWriteResult {
  const paths: string[] = [];
  const loaded = Object.fromEntries(
    RPC_BRIDGE_IDS.map((id) => [id, false]),
  ) as Record<RpcBridgeId, boolean>;
  for (const bridge of RPC_BRIDGES) {
    if (!bridge.enabled(flags)) continue;
    try {
      paths.push(writers[bridge.id](absLineageDir, flags));
      loaded[bridge.id] = true;
    } catch (err) {
      console.warn(`[${bridge.logId}] could not write the ${bridge.warning} extension:`, err);
    }
  }
  return { paths, loaded };
}

export type CouncilSpawnResult =
  | { status: "disabled"; extensionPath: null; overlayPath: null }
  | { status: "ready"; extensionPath: string; overlayPath: string | null; snapshot: CouncilRosterSnapshot }
  | { status: "unavailable"; extensionPath: string | null; overlayPath: null; failure: CouncilInitializationFailure };

/** Freezes one Council launch set before writing grants, its hash manifest, and its embedded bridge. */
export function writeCouncilForSpawn(
  absLineageDir: string,
  enabled: boolean,
  global: CouncilDocument | null,
  project: CouncilDocument | null,
): CouncilSpawnResult {
  for (const legacy of ["omp-ui-code-review.ts", "omp-ui-review.yml", "omp-ui-review-roster.json"]) {
    removeLineageArtifact(path.join(absLineageDir, legacy));
  }
  if (!enabled) {
    removeLineageArtifact(councilOverlayPath(absLineageDir));
    removeLineageArtifact(councilRosterSnapshotPath(absLineageDir));
    try {
      fs.rmSync(councilExtensionDir(absLineageDir), { recursive: true, force: true });
    } catch {
      // An unpassed stale package cannot affect this disabled spawn.
    }
    return { status: "disabled", extensionPath: null, overlayPath: null };
  }

  let stage: CouncilInitializationStage = "resolve";
  try {
    const snapshot = createCouncilRosterSnapshot(
      resolveCouncilRoster(project === null ? null : "project", { global, project }),
    );
    stage = "overlay";
    let overlayPath: string | null = null;
    if (snapshot.members.length === 0) {
      removeLineageArtifact(councilOverlayPath(absLineageDir));
    } else {
      overlayPath = writeCouncilOverlay(
        absLineageDir,
        snapshot.members.map((member) => member.model),
        snapshot.trial?.model ?? null,
      );
    }
    stage = "snapshot";
    writeCouncilRosterSnapshot(absLineageDir, snapshot);
    stage = "extension";
    const extensionPath = writeCouncilExtension(absLineageDir, { status: "ready", snapshot });
    return { status: "ready", extensionPath, overlayPath, snapshot };
  } catch (cause) {
    const failure: CouncilInitializationFailure = {
      stage,
      message: cause instanceof Error ? cause.message : String(cause),
    };
    removeLineageArtifact(councilOverlayPath(absLineageDir));
    removeLineageArtifact(councilRosterSnapshotPath(absLineageDir));
    console.warn("[council] initialization failed:", { ...failure, cause });
    let extensionPath: string | null = null;
    try {
      extensionPath = writeCouncilExtension(absLineageDir, { status: "unavailable", failure });
    } catch (diagnosticCause) {
      console.warn("[council] diagnostic extension failed:", { failure, cause: diagnosticCause });
    }
    return { status: "unavailable", extensionPath, overlayPath: null, failure };
  }
}

/** Manager-provided paths and registry mutation for prepareResumeRecord. */
export interface PrepareResumeDeps {
  sessionsRoot: string;
  archiveRoot: string;
  updateSession: (
    tabId: string,
    patch: Partial<Omit<OwnedSessionRecord, "tabId">>,
  ) => OwnedSessionRecord | undefined;
}

/** Unarchives / adopts as needed so spawn can --resume the right session. */

export async function prepareResumeRecord(
  record: OwnedSessionRecord,
  deps: PrepareResumeDeps,
): Promise<OwnedSessionRecord> {
    if (record.movedTo != null) {
      throw new Error(`this session was moved to ${record.movedTo.label} — open it there`);
    }
    if (record.worktree && !fs.existsSync(record.worktree.path)) {
      throw new Error(
        "this session's worktree checkout is gone — delete the session from the sidebar",
      );
    }
    const loc = await resolveSessionLocation(
      deps.sessionsRoot,
      deps.archiveRoot,
      record.lineageDir,
      record.sessionId,
    );
    if (loc.where === "missing") {
      // omp writes the transcript lazily, on the first turn. A record that
      // never had a session id is therefore still a fresh start, not a loss.
      if (record.sessionId === null) return record;
      throw new Error("session files are gone — delete it from the sidebar");
    }
    if (loc.where === "archived") {
      let sessionId = record.sessionId;
      if (!sessionId) {
        const m = /_([^_]+)\.jsonl\.gz$/.exec(loc.filePath);
        if (!m) throw new Error(`cannot identify archived session file ${loc.filePath}`);
        sessionId = m[1]!;
      }
      await unarchiveSession(
        deps.sessionsRoot,
        deps.archiveRoot,
        record.lineageDir,
        sessionId,
      );
      if (sessionId !== record.sessionId) {
        record = deps.updateSession(record.tabId, { sessionId }) ?? record;
      }
      const restored = await resolveSessionLocation(
        deps.sessionsRoot,
        deps.archiveRoot,
        record.lineageDir,
        sessionId,
      );
      if (restored.where === "active") await rebindCwd(restored.filePath, record);
      return record;
    }
    // Active: adopt the file's header id when it differs (stale or null id).
    try {
      const h = await hydrateSessionFile(loc.filePath);
      if (h.id && h.id !== record.sessionId) {
        record =
          deps.updateSession(record.tabId, {
            sessionId: h.id,
            cachedTitle: h.title ?? record.cachedTitle,
            cachedModified: h.mtime.toISOString(),
          }) ?? record;
      }
    } catch {
      // Head unreadable — spawn proceeds without --resume.
    }
    await rebindCwd(loc.filePath, record);
    return record;
  }

/**
 * Keeps the session file's recorded directory equal to the record's effective
 * working tree. omp refuses `--resume` for a session whose header `cwd` no
 * longer exists, which is exactly what releasing a worktree leaves behind
 * (issue #334): the checkout is gone and the session now runs in the project.
 * Never fatal — a failed rewrite loses the resume, not the session.
 */
async function rebindCwd(filePath: string, record: OwnedSessionRecord): Promise<void> {
  try {
    await rebindSessionCwd(filePath, record.worktree?.path ?? record.projectCwd);
  } catch (err) {
    console.warn(`[sessions] could not rebind ${filePath} to its working tree:`, err);
  }
}

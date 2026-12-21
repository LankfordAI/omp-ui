// The host-tools / host-URI wire contract (issue #688, ADR-0043). Pure —
// no `node:` imports, only the pure fleet constants — because renderer and desktop main share it exactly like
// browser-pane.ts: main answers host frames from the owning process, and the
// renderer keeps only the error-result fallback. The frame parsers and result
// builders live here so both sides speak the protocol off one definition that
// mirrors omp's own guards (verified against omp 18.4.3): a success tool
// result MUST carry `result.content` as an array or omp drops it as
// malformed, and a URI scheme must match `^[a-z][a-z0-9+.-]*$`.

import { deviceTool } from "./device-tool";
import { firefoxTool } from "./firefox-tool";
import { BROWSER_PANE_GUIDE_URI, DISPATCH_GUIDE_URI, VAULT_GUIDE_URI } from "./guides";
import {
  ROUTINE_COST_MAX_USD,
  ROUTINE_DEFAULT_TIMEOUT_MINUTES,
  ROUTINE_ID_PATTERN,
  ROUTINE_INSTRUCTIONS_MAX,
  ROUTINE_NAME_MAX,
  ROUTINE_SCRIPT_MAX,
  ROUTINE_TIMEOUT_MAX_MINUTES,
} from "./routine";
import {
  AGENT_AVATAR_MAX,
  AGENT_INSTRUCTIONS_MAX as AGENT_TOOL_INSTRUCTIONS_MAX,
  AGENT_NAME_MAX,
  AGENT_PURPOSE_MAX_BYTES,
} from "./agents/agent-tool-args";
import { issueDraftTool, issueFileTool } from "./issue-tool";
import { themeListTool, themeSetTool, themeTool } from "./theme-tool";
import {
  FLEET_BATCH_MAX,
  FLEET_COMMAND_MAX,
  FLEET_DETACHED_EXEC_TIMEOUT_MS,
  FLEET_EXEC_POLL_WAIT_MAX_MS,
  FLEET_REQUIRES_MAX,
  FLEET_SEND_MAX,
  FLEET_STATUS_WAIT_MAX_MS,
  FLEET_TOOLS,
} from "./fleet";
import { PROJECT_TOOLS, SESSION_TOOLS } from "./session-dispatch";
import { FLEET_SYNC_BASE_MODES } from "./fleet-git-sync";
import {
  ARTIFACT_CAPTURE_TOOL_NAME,
  ARTIFACTS_SPEC_URI,
  HTML_ARTIFACT_DEFAULT_HEIGHT,
  HTML_ARTIFACT_MAX_BYTES,
  HTML_ARTIFACT_MAX_HEIGHT,
  HTML_ARTIFACT_MIN_HEIGHT,
  HTML_ARTIFACT_TITLE_MAX,
  HTML_ARTIFACT_TOOL_NAME,
} from "./html-artifact";
import {
  OPENUI_SPEC_SECTIONS,
  OPENUI_SPEC_URI,
  OPENUI_TITLE_MAX,
  OPENUI_TOOL_NAME,
  openUiSpecSectionUri,
} from "./openui-contract";
import {
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_LIMITS,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
} from "./swarm";
import {
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_SEND_BUILDER_TOOL_NAME,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
} from "./plan-review";
import {
  SECRET_EXEC_MAX_ARGV,
  SECRET_EXEC_MAX_TIMEOUT_MS,
  SECRET_EXEC_TOOL_NAME,
  SECRET_HTTP_MAX_TIMEOUT_MS,
  SECRET_HTTP_METHODS,
  SECRET_HTTP_TOOL_NAME,
  SECRET_INJECT_PREFIX_MAX_CHARS,
  SECRET_REASON_MAX_CHARS,
} from "./secret-request";

/** The one scheme omp-ui registers. Not in omp's reserved built-in set. */
export const HOST_URI_SCHEME = "omp-ui";

/** Namespaced so a collision (which rejects the WHOLE `set_host_tools`
    command) can never fire against a built-in or extension tool. */
export const HOST_NOTIFY_TOOL_NAME = "omp-ui_notify";

/** omp's reserved built-in internal-URL schemes; never register one of these. */
export const RESERVED_HOST_URI_SCHEMES: readonly string[] = [
  "omp",
  "agent",
  "artifact",
  "memory",
  "local",
  "skill",
  "rule",
  "mcp",
  "issue",
  "pr",
  "history",
  "ssh",
  "xd",
  "vault",
];

export interface RpcHostUriSchemeDefinition {
  scheme: string;
  description?: string;
  writable?: boolean;
  immutable?: boolean;
}

export interface RpcHostToolDefinition {
  name: string;
  label?: string;
  description: string;
  parameters: Record<string, unknown>;
  hidden?: boolean;
  loadMode?: "essential" | "discoverable";
}

/**
 * The `omp-ui` scheme registration: read-only, immutable virtual files.
 * Writes are omitted deliberately — a model that could overwrite e.g. the
 * plan file would break the preflight's `sourceHash` integrity gate.
 */
export interface HostUriSchemeOptions {
  /** Include the OpenUI component spec URIs; defaults to true. */
  renderUi?: boolean;
  /** Include the Artifacts authoring spec URI; defaults to true. */
  artifacts?: boolean;
}

export function hostUriSchemeDefinition(
  opts: HostUriSchemeOptions = {},
): RpcHostUriSchemeDefinition {
  const parts = [
    "the session's current plan (omp-ui://plan)",
    "the day's session index (omp-ui://sessions)",
    `on-demand session guides (${DISPATCH_GUIDE_URI}, ${VAULT_GUIDE_URI}, ${BROWSER_PANE_GUIDE_URI})`,
  ];
  if (opts.renderUi !== false) {
    parts.push(
      `the OpenUI component spec (${OPENUI_SPEC_URI} and sections ${OPENUI_SPEC_SECTIONS.map(openUiSpecSectionUri).join(", ")})`,
    );
  }
  if (opts.artifacts !== false) {
    parts.push(`the Artifacts authoring spec (${ARTIFACTS_SPEC_URI})`);
  }
  const last = parts.pop()!;
  const list = parts.length > 0 ? `${parts.join(", ")}, and ${last}` : last;
  return {
    scheme: HOST_URI_SCHEME,
    description: `omp-ui app-owned virtual files: ${list}`,
    writable: false,
    immutable: true,
  };
}

export type SwarmHostToolRole = "none" | "coordinator" | "member";
export type PlanReviewHostToolRole = "none" | "planner" | "builder";
export interface HostToolOptions {
  vault: boolean;
  /** Register `omp-ui_render_ui`; defaults to true when omitted (#1740). */
  renderUi?: boolean;
  /** Register `omp-ui_render_html`; defaults to true when omitted (#1740). */
  renderHtml?: boolean;
  sessions?: boolean;
  /** Register `omp-ui_project_list` and `omp-ui_project_add`; defaults to false (#1740). */
  projects?: boolean;
  fleet: boolean;
  device: boolean;
  theme: boolean;
  issues: boolean;
  artifacts: boolean;
  /** Registers omp-ui_artifact_capture (essential) only when this tab owns an active refresh request.
   *  Requires artifacts: true; ignored when artifacts is false. */
  artifactCapture?: boolean;
  routines: boolean;
  /** Registers the three discoverable agent-authoring tools; gated on Persistent Agents and a local, non-private, interactive session. */
  agents?: boolean;
  swarmRole?: SwarmHostToolRole;
  planReviewRole?: PlanReviewHostToolRole;
  secrets?: boolean;
  /** Registers omp-ui_firefox (essential) only when this local desktop session holds an active Firefox Companion grant. */
  firefox?: boolean;
}
/** The routine host tools (ADR-0100 amendments, extended by #1311): the full Routines surface; only create and an explicit update arm decision stay constrained. */
export const ROUTINE_CREATE_TOOL_NAME = "omp-ui_routines_create";
export const ROUTINE_UPDATE_TOOL_NAME = "omp-ui_routines_update";
/** Full state behind `routines:getState`: every routine's complete config, run history, active run. (#1311) */
export const ROUTINE_LIST_TOOL_NAME = "omp-ui_routines_list";
/** Delete a routine behind `routines:remove` — destructive, same service guard as the UI. (#1311) */
export const ROUTINE_REMOVE_TOOL_NAME = "omp-ui_routines_remove";
/** Fire once behind `routines:runNow`; refuses while another routine is turning. (#1311) */
export const ROUTINE_RUN_NOW_TOOL_NAME = "omp-ui_routines_run_now";
/** The fire-time compiler preview behind `routines:dryRun`; zero writes, zero spawns. (#1311) */
export const ROUTINE_DRY_RUN_TOOL_NAME = "omp-ui_routines_dry_run";
/** Exact tool keys for a project behind `routines:toolCatalog`, so allow/deny need no guessing. (#1311) */
export const ROUTINE_TOOL_CATALOG_TOOL_NAME = "omp-ui_routines_tool_catalog";
/** Run one hook command on demand behind `routines:testScript`; nothing persisted. (#1311) */
export const ROUTINE_TEST_SCRIPT_TOOL_NAME = "omp-ui_routines_test_script";
/** Stage a Persistent agent create proposal; writes nothing — only the human's Create in the Team dialog persists. */
export const AGENTS_PROPOSE_CREATE_TOOL_NAME = "omp-ui_agents_propose_create";
/** Fenced identity edit on the local owner; a behavioral change forces the agent paused. */
export const AGENTS_UPDATE_TOOL_NAME = "omp-ui_agents_update";
/** Read-only identity roster projection; never memory, messages, grants, outputs, or bindings. */
export const AGENTS_LIST_TOOL_NAME = "omp-ui_agents_list";

/** Notify (discoverable), render_html, and render_ui (essential) are always present; registered vaults enable the ten essential vault tools; the session gate enables essential omp-ui_session_dispatch and omp-ui_project_list plus discoverable session follow-ups and omp-ui_project_add; the fleet host gate enables the six discoverable remote fleet tools; the device agent-access setting enables essential omp-ui_device; the theme agent-access setting enables discoverable omp-ui_theme_save, omp-ui_theme_set and omp-ui_theme_list; the issue agent-access setting enables discoverable omp-ui_issue_draft and omp-ui_issue_file; artifacts + artifactCapture enables essential omp-ui_artifact_capture; the Routines gate enables the eight discoverable routines tools; the agent-authoring gate enables the three discoverable omp-ui_agents tools; swarmRole enables essential swarm tools; the session-secrets gate enables essential omp-ui_secret_exec and omp-ui_secret_http. */
export function hostToolsDefinition(
  opts: HostToolOptions = { vault: false, sessions: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false, secrets: false },
): RpcHostToolDefinition[] {
  const tools: RpcHostToolDefinition[] = [
    {
      name: HOST_NOTIFY_TOOL_NAME,
      description:
        "Post an OS desktop notification to the user with the given message. Use sparingly: it interrupts, like an attention transition.",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "The notification body." },
          title: {
            type: "string",
            description: "Optional title; defaults to the session's sidebar title.",
          },
        },
        required: ["message"],
      },
    },
  ];
  const renderHtml = opts.renderHtml !== false;
  const renderUi = opts.renderUi !== false;
  const projects = opts.projects === true;
  if (renderHtml) tools.push(renderHtmlTool(opts.artifacts, renderUi));
  if (renderUi) tools.push(renderUiTool(opts.artifacts));
  if (opts.vault) tools.push(...vaultTools());
  if (opts.sessions) tools.push(...sessionTools({ projects, fleet: opts.fleet }));
  if (projects) tools.push(...projectTools({ sessions: opts.sessions === true, routines: opts.routines }));
  if (opts.fleet) tools.push(...fleetTools({ projects }));
  if (opts.device) tools.push(deviceTool());
  if (opts.firefox === true) tools.push(firefoxTool());
  if (opts.theme) tools.push(themeTool(), themeSetTool(), themeListTool());
  if (opts.issues) tools.push(issueDraftTool(), issueFileTool());
  if (opts.artifacts && opts.artifactCapture === true) tools.push(artifactCaptureTool());
  if (opts.routines)
    tools.push(
      routineCreateTool({ projects }),
      routineUpdateTool(),
      routineListTool(),
      routineRemoveTool(),
      routineRunNowTool(),
      routineDryRunTool(),
      routineToolCatalogTool(),
      routineTestScriptTool(),
    );
  if (opts.agents) tools.push(agentProposeCreateTool(), agentUpdateTool(), agentListTool());
  const swarmRole = opts.swarmRole ?? "none";
  if (swarmRole === "coordinator") {
    tools.push(swarmCoordinatorTool(), swarmPostTool(), swarmReadTool());
  } else if (swarmRole === "member") {
    tools.push(swarmPostTool(), swarmReadTool());
  }
  const planReviewRole = opts.planReviewRole ?? "none";
  if (planReviewRole === "builder") {
    tools.push(planAskPlannerTool());
  } else if (planReviewRole === "planner") {
    tools.push(planSendBuilderTool(), planReviewCompleteTool());
  }
  if (opts.secrets === true) {
    tools.push(secretExecTool(), secretHttpTool());
  }
  return tools;
}

const ROUTINE_SCRIPTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    pre: { type: "string", maxLength: ROUTINE_SCRIPT_MAX },
    post: { type: "string", maxLength: ROUTINE_SCRIPT_MAX },
  },
} as const;

const ROUTINE_NOTIFICATIONS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    onStart: { type: "boolean", description: "Post an OS notification when a routine run starts." },
    onComplete: { type: "boolean", description: "Post an OS notification when a routine run completes." },
    onFail: { type: "boolean", description: "Post an OS notification when a routine run fails (pre-spawn or in-run)." },
    onApproval: { type: "boolean", description: "Post an OS notification when a routine run pauses on an Approval card." },
    agentMessage: {
      type: "boolean",
      description:
        "Effective only when onComplete is true: allows omp-ui_notify without prompting and asks the agent for a brief completion summary (falls back to a host notice if none is sent).",
    },
  },
} as const;

const ROUTINE_ARTIFACT_BINDING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["artifactId", "datasetIds", "autoApply"],
  properties: {
    artifactId: {
      type: "string",
      pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
      description: "UUID of a kept, managed artifact the routine refreshes on every fire.",
    },
    datasetIds: {
      type: "array",
      minItems: 1,
      maxItems: 32,
      uniqueItems: true,
      items: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" },
      description: "Dataset keys from the artifact's current definition to refresh.",
    },
    autoApply: {
      type: "boolean",
      description: "When true, the host applies staged captures without review if every store fence holds.",
    },
  },
} as const;

/**
 * The routine authoring tool (ADR-0100 amendment, extended by #1311). The
 * answerer forces `enabled: false` server-side: an agent may author a
 * routine, only the Routines view or an explicit omp-ui_routines_update with
 * `enabled: true` arms one.
 */
function routineCreateTool(opts: { projects: boolean }): RpcHostToolDefinition {
  const projectCwdHint = opts.projects
    ? "projectCwd must be a registered project path (omp-ui_project_list lists them)."
    : "projectCwd must be a registered project path.";
  return {
    name: ROUTINE_CREATE_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Create a disabled scheduled Routine in the user's Routines library when the user explicitly asks for a recurring run. " +
      "Never use it for one-off timing of your own work. The routine is always saved DISABLED and cannot be enabled or run by you; use omp-ui_routines_update to edit it later, including an explicit enabled:true to arm it only when the user asked for that. The user must otherwise open it and turn on the enable switch before it ever fires. " +
      `${projectCwdHint} allow lists exact omp tool keys the routine may use unprompted; deny hard-denies keys at fire time (omp-ui_routines_tool_catalog lists the exact keys for a project); anything else prompts the user at fire time. ` +
      `name ≤ 80 characters, instructions ≤ ${ROUTINE_INSTRUCTIONS_MAX}, timeZone an IANA zone, schedule a cron expression. ` +
      `scripts are optional shell hooks run before/after each fire (≤ ${ROUTINE_SCRIPT_MAX} characters per phase); they land only in the disabled draft and are shown to the user for review before they can ever run. ` +
      "Paste the returned Markdown review link verbatim into your reply so the user can open the routine for review.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "instructions", "schedule", "timeZone", "projectCwd", "mode", "allow"],
      properties: {
        name: { type: "string", maxLength: ROUTINE_NAME_MAX },
        instructions: { type: "string", maxLength: ROUTINE_INSTRUCTIONS_MAX },
        schedule: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "expr"],
          properties: { kind: { const: "cron" }, expr: { type: "string" } },
        },
        timeZone: { type: "string", description: "IANA time zone, e.g. America/New_York." },
        projectCwd: { type: "string", description: "Registered project path the routine runs in." },
        workspace: {
          type: "string",
          enum: ["worktree", "checkout"],
          description: 'Run isolation; omit = "worktree" (a fresh worktree each fire). "checkout" runs in the registered checkout itself.',
        },
        mode: {
          type: "string",
          enum: ["plan", "build"],
          description: 'Execution mode. Artifact-bound routines require "build" (Plan mode disables omp-ui_artifact_capture).',
        },
        model: { type: ["string", "null"], description: "Model selector; null = machine default." },
        thinkingLevel: { type: ["string", "null"], description: "Thinking level; null = machine default." },
        allow: { type: "array", items: { type: "string" }, description: "Exact omp tool keys allowed unprompted at fire time." },
        deny: {
          type: "array",
          items: { type: "string" },
          description: "Exact omp tool keys hard-denied at fire time; omit or [] = none.",
        },
        artifact: {
          oneOf: [ROUTINE_ARTIFACT_BINDING_SCHEMA, { type: "null" }],
          description: 'Scheduled-refresh binding (ADR-0101); omit = plain routine. Requires mode: "build" (Plan mode disables omp-ui_artifact_capture).',
        },
        warnUsd: { type: ["number", "null"], minimum: 0, maximum: ROUTINE_COST_MAX_USD, description: "Spend warning cap; null = registry default." },
        maxUsd: { type: ["number", "null"], minimum: 0, maximum: ROUTINE_COST_MAX_USD, description: "Spend hard cap; null = registry default." },
        timeoutMinutes: {
          type: ["integer", "null"],
          minimum: 0,
          maximum: ROUTINE_TIMEOUT_MAX_MINUTES,
          description: `Wall-clock run timeout in minutes; null = default (${ROUTINE_DEFAULT_TIMEOUT_MINUTES} min), 0 = unlimited.`,
        },
        scripts: {
          ...ROUTINE_SCRIPTS_SCHEMA,
          description: "Optional pre/post run hooks; omitted phase means no hook.",
        },
        notifications: {
          ...ROUTINE_NOTIFICATIONS_SCHEMA,
          description: "Optional OS notification preferences; omitted flags default to false.",
        },
      },
    },
  };
}

/**
 * The routine editing tool (ADR-0100 amendment 2, extended by #1311).
 * Field-level merge over the stored record; an edit that omits `enabled`
 * forces `enabled: false` — editing a live routine disarms scheduled firing
 * until a human re-arms it or the user explicitly asks the agent to arm it
 * with `enabled: true`.
 */
function routineUpdateTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_UPDATE_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Edit an existing scheduled Routine in the user's Routines library when the user explicitly asks to change it. " +
      "Field-level merge: only the fields you send change; absent fields keep their current values. warnUsd/maxUsd merge individually; scripts.pre/post merge per phase (send \"\" to clear one hook, omit to keep it); notifications flags merge individually; " +
      "allow replaces the allow list and deny replaces the deny list — omit a list to preserve it, send [] to clear it. " +
      "For model, thinkingLevel, warnUsd, maxUsd, timeoutMinutes: send null to reset to the machine/registry/30-min default, omit the key to leave it alone. " +
      "Any update that does not carry an explicit enabled field saves the routine DISABLED, even one that was enabled — the user must turn the enable switch back on, or you may pass enabled:true only when the user explicitly asked to arm/re-enable it. Arming this way is an explicit act; destructive actions (delete) and run-now stay available through the dedicated tools and remain visible in the Routines view. " +
      `name ≤ 80 characters, instructions ≤ ${ROUTINE_INSTRUCTIONS_MAX}, timeZone an IANA zone, schedule a cron expression, scripts phases ≤ ${ROUTINE_SCRIPT_MAX} characters. ` +
      "Paste the returned Markdown review link verbatim into your reply and tell the user whether the routine is left disabled (they must re-enable) or armed at their request.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", pattern: ROUTINE_ID_PATTERN.source, description: "The routine id (from omp-ui_routines_create or the Routines view)." },
        name: { type: "string", maxLength: ROUTINE_NAME_MAX },
        instructions: { type: "string", maxLength: ROUTINE_INSTRUCTIONS_MAX },
        schedule: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "expr"],
          properties: { kind: { const: "cron" }, expr: { type: "string" } },
        },
        timeZone: { type: "string", description: "IANA time zone, e.g. America/New_York." },
        projectCwd: { type: "string", description: "New registered project path; the workspace choice is kept from the stored routine unless workspace is sent." },
        workspace: {
          type: "string",
          enum: ["worktree", "checkout"],
          description: 'New run isolation; omit = keep the stored choice. "checkout" runs in the registered checkout itself.',
        },
        mode: {
          type: "string",
          enum: ["plan", "build"],
          description: 'Execution mode. Artifact-bound routines require "build" (Plan mode disables omp-ui_artifact_capture).',
        },
        model: { type: ["string", "null"], description: "Model selector; null = machine default; omit = leave unchanged." },
        thinkingLevel: { type: ["string", "null"], description: "Thinking level; null = machine default; omit = leave unchanged." },
        allow: { type: "array", items: { type: "string" }, description: "Replaces the exact omp tool keys allowed unprompted; omit = preserve the current list." },
        deny: {
          type: "array",
          items: { type: "string" },
          description: "Replaces the exact omp tool keys hard-denied at fire time; omit = preserve, [] = clear.",
        },
        artifact: {
          oneOf: [ROUTINE_ARTIFACT_BINDING_SCHEMA, { type: "null" }],
          description: 'Scheduled-refresh binding (ADR-0101); null clears it, omit = leave unchanged. Requires mode: "build" (Plan mode disables omp-ui_artifact_capture).',
        },
        enabled: {
          type: "boolean",
          description:
            "Arm (true) or disarm (false) scheduled firing. Omit = the routine is saved disabled like every agent edit; pass true ONLY when the user explicitly asked to enable this routine.",
        },
        warnUsd: { type: ["number", "null"], minimum: 0, maximum: ROUTINE_COST_MAX_USD, description: "Spend warning cap; null = registry default; omit = leave unchanged." },
        maxUsd: { type: ["number", "null"], minimum: 0, maximum: ROUTINE_COST_MAX_USD, description: "Spend hard cap; null = registry default; omit = leave unchanged." },
        timeoutMinutes: {
          type: ["integer", "null"],
          minimum: 0,
          maximum: ROUTINE_TIMEOUT_MAX_MINUTES,
          description: `Wall-clock run timeout in minutes; null = default (${ROUTINE_DEFAULT_TIMEOUT_MINUTES} min); 0 = unlimited; omit = leave unchanged.`,
        },
        scripts: {
          ...ROUTINE_SCRIPTS_SCHEMA,
          description: "Pre/post run hooks; an omitted phase keeps its current hook, an empty string clears it.",
        },
        notifications: {
          ...ROUTINE_NOTIFICATIONS_SCHEMA,
          description: "OS notification preferences; omitted flags keep their current values.",
        },
      },
    },
  };
}

/**
 * The read surface behind `routines:getState` (#1311): every stored routine's
 * complete config, the run-history rows, and which run is active now. Answers
 * as compact JSON the agent can read directly; pass an id for one routine.
 */
function routineListTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_LIST_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "List the user's scheduled Routines, their full config, recent run history, and active runs (read-only). " +
      "Pass an id to get one routine's complete record (tool policy, scripts, caps, notifications, artifact binding). " +
      "Answers as JSON: routines[], runs[] (audit rows: firedAtMs, trigger, outcome, reasonCode), activeRunTabId, activeRunTabIds, defaultWarnCostUsd, defaultMaxCostUsd.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", pattern: ROUTINE_ID_PATTERN.source, description: "Optional routine id; omit to list every routine." },
      },
    },
  };
}

/** Destructive but service-guarded like the UI's delete (#1311). */
function routineRemoveTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_REMOVE_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Permanently delete a scheduled Routine and its run history when the user explicitly asks to remove it. " +
      "Call it ONLY when the user explicitly asked to delete/remove that exact routine — this is destructive and cannot be undone. " +
      "A run in flight keeps running; surviving sessions lose the routine marker. Refused while the Routines gate is off, like every other routine operation.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", pattern: ROUTINE_ID_PATTERN.source, description: "The routine id to delete." },
      },
    },
  };
}

/** Fires once; keeps the scheduler's lane/overlap guards verbatim (#1311). */
function routineRunNowTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_RUN_NOW_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Trigger a scheduled Routine to run immediately without advancing its schedule when the user explicitly asks. " +
      "Call it ONLY when the user explicitly asked to run that routine now. " +
      "Refused when the Routines gate is off, when the routine's previous run is still open, when another routine is already active on this project or refreshing the same bound artifact, or when the host concurrency limit is reached — the same guards the Routines view enforces. " +
      "The fire starts a real session and can spend money up to the routine's caps.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", pattern: ROUTINE_ID_PATTERN.source, description: "The routine id to fire now." },
      },
    },
  };
}

/** The compiled-policy preview (#1311); reuses the draft/saved dry-run request. */
function routineDryRunTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_DRY_RUN_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Preview how a saved or draft Routine compiles its per-tool approval policy, next fire time, caps, and warnings. " +
      "Shows allow/prompt/deny per catalogued tool, next fire time when enabled, effective spend caps, wall-clock timeout, notifications, and warnings (newly-added tools, missing keys, CLI-bypass). " +
      "Writes nothing and starts nothing. Preview a saved routine by id, or an unsaved configuration by passing the full draft input.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      oneOf: [
        { properties: { kind: { const: "saved" }, id: { type: "string" } }, required: ["id"] },
        { properties: { kind: { const: "draft" }, input: { type: "object" } }, required: ["input"] },
      ],
      properties: {
        kind: { type: "string", enum: ["saved", "draft"], description: "Preview a stored routine or an unsaved draft." },
        id: { type: "string", pattern: ROUTINE_ID_PATTERN.source, description: "Routine id (kind saved)." },
        input: {
          type: ["object", "null"],
          description:
            'Full RoutineInput draft (kind draft): name, instructions, schedule { kind:"cron", expr }, timeZone, destination { projectCwd, workspace }, mode, model, thinkingLevel, spend { warnUsd, maxUsd }, toolPolicy { allow, deny }, scripts { pre, post }, timeoutMinutes, notifications, artifact, enabled.',
        },
      },
    },
  };
}

/** Exact policy keys for one project (#1311). */
function routineToolCatalogTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_TOOL_CATALOG_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "List exact omp tool keys (built-ins, vault, MCP) available to a Routine in a registered project. " +
      "Use this so allow/deny lists need no guessing. " +
      "Answers as JSON: tools[] with key, source, group, groupLabel, description, plus staleServers and enumerationError when some MCP server could not be enumerated.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["projectCwd"],
      properties: {
        projectCwd: { type: "string", description: "Registered project path whose tool inventory to enumerate." },
      },
    },
  };
}

/** Attended hook test (#1283), now agent-reachable with the same caps (#1311). */
function routineTestScriptTool(): RpcHostToolDefinition {
  return {
    name: ROUTINE_TEST_SCRIPT_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Execute a Routine pre/post hook command on demand in a registered project and return exit code and output tails. " +
      `Nothing is persisted: no store write, run row, or notice. Command ≤ ${ROUTINE_SCRIPT_MAX} characters. It really executes the command in that project — call it when the user asked to test a hook command, not as a general shell.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["projectCwd", "command"],
      properties: {
        projectCwd: { type: "string", description: "Registered project path the hook command runs in." },
        command: { type: "string", maxLength: ROUTINE_SCRIPT_MAX, description: "The shell command to test." },
      },
    },
  };
}

/**
 * The agent-authoring create proposal. Like `routineCreateTool`, the human is
 * the launch: the answerer stages a draft and opens the New agent form
 * prefilled; nothing lands in the owner database until the user presses
 * Create. Identity fields only — grants, bindings, schedules, budgets, mode,
 * and every other widened-access field are refused by name, not ignored.
 */
function agentProposeCreateTool(): RpcHostToolDefinition {
  return {
    name: AGENTS_PROPOSE_CREATE_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Stage a Persistent agent identity proposal for the user's review when the user explicitly asks you to author a new agent. " +
      "It writes nothing: the host opens the Team view's New agent form with your draft filled in, and the user must review every field and press Create themselves — nothing exists until they do. Never claim an agent was created until the user says they pressed Create. " +
      `Identity fields only: name ≤ ${AGENT_NAME_MAX} characters, purpose ≤ ${AGENT_PURPOSE_MAX_BYTES} bytes, instructions ≤ ${AGENT_TOOL_INSTRUCTIONS_MAX} characters, avatar a short emoji or letter string, timeZone an IANA zone. ` +
      "Omit modelId unless the user named a model. promoteSessionId (the session whose transcript excerpts should seed the agent) is optional; omit it for a from-scratch agent. " +
      "Interview the user first (purpose, what it should watch out for, which model) and draft the identity from their answers; do not invent grants, schedules, or access of any kind.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string", maxLength: AGENT_NAME_MAX, description: "The agent's display name." },
        purpose: { type: "string", description: "What the agent is for, in the user's terms." },
        instructions: { type: "string", description: "Standing instructions for the agent; reviewed by the human before Create." },
        avatar: { type: "string", maxLength: AGENT_AVATAR_MAX, description: "Short emoji or letter avatar." },
        modelId: { type: ["string", "null"], description: "Model selector; omit unless the user named one. null = machine default." },
        thinkingLevel: { type: ["string", "null"], description: "Thinking level; null = machine default." },
        timeZone: { type: "string", description: "IANA time zone, e.g. America/New_York; defaults to the session's zone." },
        promoteSessionId: { type: "string", description: "Session id whose excerpts seed the agent (promote mode); omit for from-scratch." },
      },
    },
  };
}

/**
 * The fenced identity edit. Rides the store's own `edit` intent with the
 * caller's `expectedRevision`, so a stale write conflicts instead of
 * clobbering; a behavioral change (anything besides name/avatar) forces the
 * agent paused and the answer reports it.
 */
function agentUpdateTool(): RpcHostToolDefinition {
  return {
    name: AGENTS_UPDATE_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "Edit an existing Persistent agent's identity fields when the user explicitly asks to change it. " +
      "Fenced: pass the agent's current revision from omp-ui_agents_list as expectedRevision; a stale revision conflicts and you must re-list and only retry when the user confirms. " +
      "Field-level merge: only the fields you send change; omitted keys keep their current values. " +
      `Identity fields only: name ≤ ${AGENT_NAME_MAX} characters, purpose ≤ ${AGENT_PURPOSE_MAX_BYTES} bytes, instructions ≤ ${AGENT_TOOL_INSTRUCTIONS_MAX} characters, avatar a short emoji or letter string, timeZone an IANA zone. ` +
      "Changing any behavioral field (purpose, instructions, modelId, thinkingLevel, timeZone) pauses the agent automatically; the user must resume it deliberately in Team. Cosmetic-only edits (name, avatar) never change state. " +
      "Report the new revision and the pause when one happened.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "agentId", "expectedRevision"],
      properties: {
        name: { type: "string", maxLength: AGENT_NAME_MAX, description: "The agent's new display name." },
        agentId: { type: "string", description: "The agent id from omp-ui_agents_list." },
        expectedRevision: { type: "integer", minimum: 1, description: "The agent's current revision (from omp-ui_agents_list)." },
        purpose: { type: "string", description: "New purpose; omit to keep the current one. Pauses the agent." },
        instructions: { type: "string", description: "New standing instructions; omit to keep the current ones. Pauses the agent." },
        avatar: { type: "string", maxLength: AGENT_AVATAR_MAX, description: "New avatar; cosmetic, never pauses." },
        modelId: { type: ["string", "null"], description: "New model selector; null resets to machine default. Pauses the agent." },
        thinkingLevel: { type: ["string", "null"], description: "New thinking level; null resets to machine default. Pauses the agent." },
        timeZone: { type: "string", description: "IANA time zone; omit to keep the current one. Pauses the agent." },
      },
    },
  };
}

/**
 * The read-only roster projection. Answers compact JSON of identity fields
 * only — never memory, messages, grants, outputs, or bindings.
 */
function agentListTool(): RpcHostToolDefinition {
  return {
    name: AGENTS_LIST_TOOL_NAME,
    loadMode: "discoverable",
    description:
      "List the local owner's Persistent agents as compact JSON: identity fields, revision, and state only — never memory, messages, grants, outputs, or bindings. " +
      "Pass agentId for one agent. Use the revision you get back as expectedRevision for omp-ui_agents_update.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        agentId: { type: "string", description: "One agent's id; omit for the whole roster." },
      },
    },
  };
}

/**
 * The interactive HTML artifact tool (issue #994, ADR-0082). Essential so the
 * model calls it by name — a discoverable tool would run through `write
 * xd://…` and the transcript would record a `write`, not this card's call.
 */
function renderHtmlTool(artifacts: boolean, renderUi: boolean): RpcHostToolDefinition {
  const opening = renderUi
    ? "Render a self-contained HTML/CSS/JS document you author this session inline in the transcript — UI prototypes, mockups, simulations, Canvas/SVG visuals — or create or revise a persistent Artifact for the user's Artifacts library. " +
      "Prefer omp-ui_render_ui for standard structured UI (charts, tables, dashboards, comparisons, forms, tabs); use this tool when custom layout, Canvas/SVG, or bespoke client-side JS goes beyond that catalog, or when the user asks for an HTML/Canvas/SVG visual or a Keep-able Artifact. "
    : "Render a self-contained HTML/CSS/JS document you author this session inline in the transcript — UI prototypes, mockups, simulations, Canvas/SVG visuals — or create or revise a persistent Artifact for the user's Artifacts library. ";
  return {
    name: HTML_ARTIFACT_TOOL_NAME,
    loadMode: "essential",
    description:
      opening +
      "Call directly as its own tool call right before your final reply; omp-ui renders the card directly below your final reply (so refer to it as \"below\", never \"above\"; calls from eval or subagents get no card and cannot be kept). " +
      `Inline every script, style, and image (data: URIs); max ${HTML_ARTIFACT_MAX_BYTES / 1024} KiB HTML. ` +
      "The document runs sandboxed with NO network (no CDNs, fetch, or external URLs), no storage, popups, forms, or navigation; theme CSS vars (--color-surface, --color-ink, etc.) and click-handler clipboard write are available." +
      (artifacts
        ? ` Read ${ARTIFACTS_SPEC_URI} before passing artifact:{...} (managed state, datasets/valueFile, provenance, limits, and window.ompArtifact API).`
        : ""),
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string", description: `Short name for screen readers and the full-view modal, at most ${HTML_ARTIFACT_TITLE_MAX} characters.` },
        html: {
          type: "string",
          description: "The complete self-contained document or body fragment, with every resource inlined.",
        },
        height: {
          type: "integer",
          minimum: HTML_ARTIFACT_MIN_HEIGHT,
          maximum: HTML_ARTIFACT_MAX_HEIGHT,
          description: `Initial frame height in CSS pixels while the document measures itself (default ${HTML_ARTIFACT_DEFAULT_HEIGHT}); after the first measurement the artifact sizes to its own content.`,
        },
        ...(artifacts ? { artifact: managedArtifactSchema() } : {}),
      },
      required: ["title", "html"],
    },
  };
}

/**
 * Inline generative UI host tool (issue #1584, ADR-0106). Essential so the model
 * emits a direct tool call whose streamed OpenUI Lang program renders natively
 * across desktop, remote web, and Android without an arbitrary-JS guest.
 */
function renderUiTool(artifacts: boolean): RpcHostToolDefinition {
  return {
    name: OPENUI_TOOL_NAME,
    loadMode: "essential",
    description:
      "Stream a rich interactive OpenUI card natively in the transcript — dashboards, charts, tables, tabs, accordions, KPI cards, comparisons, itineraries, forms, and clickable follow-ups — across desktop, web, and Android. " +
      "Use proactively (without waiting to be asked) whenever a reply centers on metrics or KPIs, numeric trends/charts, multi-item comparisons, structured tables, multi-section breakdowns, itineraries, interactive forms, or clickable next steps — instead of Markdown tables or long prose walls. " +
      "Keep plain text for brief answers, code edits, diffs, and terminal diagnostics, and do not repeat a card's contents in surrounding prose. " +
      `Read ${OPENUI_SPEC_URI} once before your first call in a session for exact component signatures, positional argument order, and examples. ` +
      "Pass raw OpenUI Lang 1.0 statements starting with root = Card([...]) and no markdown code fences. " +
      "Call directly as its own tool call; calls from eval or subagents get no transcript card. " +
      (artifacts
        ? `Optionally supply artifact:{protocolVersion:1,stateSchema,initialState,datasets,basedOn?:{referenceId}} to stage a managed OpenUI artifact (query declared datasets via Query("<datasetId>", {}, default); read ${ARTIFACTS_SPEC_URI} before passing artifact); otherwise inline all data directly (Mutation() is never supported). `
        : "Inline all data directly in statements (Query() and Mutation() live tool calls are not supported); ") +
      "External http(s) image URLs are blocked. " +
      "Interactive @ToAssistant clicks send immediately as the user's next prompt in this session.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["ui"],
      properties: {
        title: {
          type: "string",
          maxLength: OPENUI_TITLE_MAX,
          description: "Short accessible title shown on expand and fallback.",
        },
        ui: {
          type: "string",
          description: "Raw OpenUI Lang 1.0 program with root = Card([...]) as the first line. No markdown fences.",
        },
        ...(artifacts ? { artifact: managedArtifactSchema() } : {}),
      },
    },
  };
}


function managedArtifactSchema(): Record<string, unknown> {
  return { type: "object", additionalProperties: false, required: ["protocolVersion", "stateSchema", "initialState", "datasets"], properties: {
    protocolVersion: { const: 1 }, stateSchema: { type: "string", maxLength: 200 }, initialState: { type: "object" },
    datasets: { type: "array", maxItems: 32, items: artifactDatasetSchema(true) },
    basedOn: { type: "object", additionalProperties: false, required: ["referenceId"], properties: { referenceId: { type: "string", format: "uuid" } } },
  } };
}

function artifactDatasetSchema(allowValueFile = false): Record<string, unknown> {
  return { type: "object", additionalProperties: false, required: ["id", "title", "schema", "provenance", ...(allowValueFile ? [] : ["value"])],
    ...(allowValueFile ? { oneOf: [{ required: ["value"] }, { required: ["valueFile"] }] } : {}),
    properties: {
    id: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" }, title: { type: "string", maxLength: 200 }, schema: { type: "string", maxLength: 200 }, value: {},
    ...(allowValueFile ? { valueFile: { type: "string", description: "Render-only reference to a session-local UTF-8 JSON file using local://; mutually exclusive with value." } } : {}),
    provenance: { type: "object", additionalProperties: false, required: ["source", "method", "refresh"], properties: {
      source: { type: "object", additionalProperties: false, required: ["kind", "label"], properties: { kind: { enum: ["file", "url", "database", "manual", "derived"] }, label: { type: "string" }, locator: { type: "string" } } },
      method: { type: "object", additionalProperties: false, required: ["kind", "description"], properties: { kind: { enum: ["import", "query", "extract", "manual", "derive"] }, description: { type: "string" }, parameters: { type: "object" } } },
      capturedAt: { type: "string", format: "date-time" },
      refresh: { type: "object", additionalProperties: false, required: ["kind", "requiredSources"], properties: { kind: { enum: ["session", "manual", "none"] }, instructions: { type: "string" }, requiredSources: { type: "array", items: { type: "string" } } } },
    } },
  } };
}

function artifactCaptureTool(): RpcHostToolDefinition {
  return {
    name: ARTIFACT_CAPTURE_TOOL_NAME,
    loadMode: "essential",
    description:
      "Report an exact human-prepared refreshRequestId in this ordinary session. Call directly as its own tool call so the capture can be reviewed. " +
      "Status captured requires the complete selected datasets (inline value only; valueFile is not supported) and must omit message; status failed requires a short credential-free message and must omit datasets. " +
      "Omit inapplicable fields rather than passing null. Both are stage-only: the user alone chooses Apply, and failure preserves the last good data. " +
      `Supply unchanged dataset schemas and exact credential-free provenance; no code, Keep, acceptance, deletion, or manual state mutation is available. Read ${ARTIFACTS_SPEC_URI} for dataset provenance and limit rules.`,
    parameters: { type: "object", additionalProperties: false, required: ["refreshRequestId", "status"], properties: { refreshRequestId: { type: "string", format: "uuid" }, status: { type: "string", enum: ["captured", "failed"] }, datasets: { type: "array", maxItems: 32, items: artifactDatasetSchema() }, message: { type: "string", maxLength: 2048 } } },
  };
}

function vaultTools(): RpcHostToolDefinition[] {
  const vault = {
    type: "string",
    description: "Registry name of the vault. Omit to use this project's vault.",
  };
  return [
    {
      name: "omp-ui_vault_search",
      loadMode: "essential",
      description:
        "Search the user's Obsidian vault by note title, body text, tags and frontmatter values. Every word must match, case-insensitive. Folder paths are not searched; use omp-ui_vault_list for those. Returns the true match count and ready-to-use Markdown Reply links that open the exact notes in Obsidian. Search before you create a note.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string" },
          vault,
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        },
        required: ["query"],
      },
    },
    {
      name: "omp-ui_vault_read",
      loadMode: "essential",
      description:
        "Read one note from the user's Obsidian vault, verbatim with its frontmatter. Returns a ready-to-use Markdown Reply link for the exact note and a baseHash that omp-ui_vault_edit and omp-ui_vault_link require. A bare title resolves like an Obsidian wikilink.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string", description: 'vault-relative, ".md" optional, or a bare title' },
          vault,
        },
        required: ["path"],
      },
    },
    {
      name: "omp-ui_vault_list",
      loadMode: "essential",
      description:
        "List the notes in a vault folder and its subfolders, with ready-to-use Markdown Reply links for the exact notes. Defaults to the omp-ui home folder.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          folder: { type: "string", description: "vault-relative" },
          vault,
        },
        required: [],
      },
    },
    {
      name: "omp-ui_vault_create",
      loadMode: "essential",
      description:
        `Create a note in the omp-ui home folder. omp-ui files it under this project's folder, writes the provenance frontmatter, and links it from the project's index note. Give a Title Case title with no folders and a markdown body with no frontmatter and no repeated title heading. Returns a ready-to-use Markdown Reply link for the exact note and a Wikilink to use inside vault notes. Read ${VAULT_GUIDE_URI} for note voice, linking, and cleanup rules.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          project: {
            type: "boolean",
            default: true,
            description: "false files the note at the home-folder root with no project, as for a Day write-up",
          },
          vault,
        },
        required: ["title", "body"],
      },
    },
    {
      name: "omp-ui_vault_append",
      loadMode: "essential",
      description: "Append markdown to the end of an existing note. Frontmatter is never touched.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { path: { type: "string" }, text: { type: "string" }, vault },
        required: ["path", "text"],
      },
    },
    {
      name: "omp-ui_vault_edit",
      loadMode: "essential",
      description:
        "Replace the body of a note you read this session. Frontmatter is kept byte for byte. Requires the baseHash from your latest omp-ui_vault_read of that path.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          baseHash: { type: "string" },
          content: { type: "string" },
          vault,
        },
        required: ["path", "baseHash", "content"],
      },
    },
    {
      name: "omp-ui_vault_link",
      loadMode: "essential",
      description:
        "Append one wikilink line to a note, typically this project's index note, pointing at another note in the same vault. The target must exist. Requires the baseHash from your latest read of the note being edited.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          to: { type: "string", description: "vault-relative path or bare title" },
          baseHash: { type: "string" },
          vault,
        },
        required: ["path", "to", "baseHash"],
      },
    },
    {
      name: "omp-ui_vault_rename",
      loadMode: "essential",
      description:
        "Move or retitle a note omp-ui created (omp-ui: true): `to` is a new vault-relative path (folders move it) or a bare title that keeps the source's folder. Full-path wikilinks in the writable scope follow; links only Obsidian can fix are reported. Never clobbers an existing note; Index notes and notes you did not create are refused. Requires the baseHash from your latest read of the note.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string", description: "existing note; exact vault-relative path" },
          to: { type: "string", description: "new vault-relative path (a move) or bare title (a retitle)" },
          baseHash: { type: "string" },
          vault,
        },
        required: ["path", "to", "baseHash"],
      },
    },
    {
      name: "omp-ui_vault_delete",
      loadMode: "essential",
      description:
        "Remove a stale note omp-ui created, inside the write boundary. Strips its Index link lines; other inbound links are reported, never edited. Refuses Index notes and notes you did not create (rename or delete those in Obsidian). Requires the baseHash from your latest read of the note.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          baseHash: { type: "string" },
          vault,
        },
        required: ["path", "baseHash"],
      },
    },
    {
      name: "omp-ui_vault_refactor",
      loadMode: "essential",
      description:
        "Combine several notes into one cohesive document: every source (1-20) must have been read this session with its own baseHash, is merged into `content`, and is deleted after the write. `into` is an existing note path (its baseHash required, frontmatter kept) or a new Title Case title filed like omp-ui_vault_create. Links to deleted sources are rewritten or reported. To rewrite a single note without deleting anything, use omp-ui_vault_edit instead.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          into: { type: "string", description: "existing note path or new Title Case title" },
          content: { type: "string", description: "the consolidated markdown body; no frontmatter" },
          baseHash: { type: "string", description: "required only when into is an existing note" },
          sources: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            items: {
              type: "object",
              additionalProperties: false,
              properties: { path: { type: "string" }, baseHash: { type: "string" } },
              required: ["path", "baseHash"],
            },
          },
          tags: { type: "array", items: { type: "string" } },
          project: {
            type: "boolean",
            default: true,
            description: "false files a new into at the home-folder root with no project",
          },
          vault,
        },
        required: ["into", "content", "sources"],
      },
    },
  ];
}

/**
 * The session scheduling tools (issues #899, #959, #978, #1164, #1165, #1629).
 * Registered on every chat (#945), and on other sessions while the user turned on
 * agent dispatch and the session was not itself agent-dispatched.
 */
function sessionTools(opts: { projects: boolean; fleet: boolean }): RpcHostToolDefinition[] {
  const [dispatch, status, send, stop, finish, settle, pull] = SESSION_TOOLS;
  const projectDesc = opts.projects
    ? "An absolute path of a project registered on this computer, or a repository key (host/owner/repo) from omp-ui_project_list."
    : "An absolute path of a project registered on this computer, or a repository key (host/owner/repo).";
  const machinesDesc =
    opts.projects && opts.fleet
      ? 'Machine nicknames from omp-ui_project_list (or omp-ui_fleet_machines when available), or "this computer". Omit to start on this computer when it has the project, else automatic placement.'
      : opts.projects
        ? 'Machine nicknames from omp-ui_project_list, or "this computer". Omit to start on this computer when it has the project, else automatic placement.'
        : opts.fleet
          ? 'Machine nicknames from omp-ui_fleet_machines, or "this computer". Omit to start on this computer when it has the project, else automatic placement.'
          : 'Joined fleet machine nicknames, or "this computer". Omit to start on this computer when it has the project, else automatic placement.';
  return [
    {
      name: dispatch,
      loadMode: "essential",
      description:
        `Start new omp sessions on this computer or joined fleet machines, each running the given prompt unattended on the target machine, in a fresh worktree by default for git projects (or directly in the project directory for a single-copy non-git project when workspace is omitted). Sessions start in Build mode; set planMode true to start them in read-only Plan mode, where a prompt that asks for a plan ends at a plan review the user answers (omp-ui_session_status then reports awaiting answer). A read-only planning session does not need its own worktree: workspace checkout is enough. Without machines, one session starts on this computer when this computer has the project with a ready model provider; leave machines out unless the user names a machine. Otherwise, and whenever count asks for more than one copy, omp-ui places the work automatically on the least-loaded machines with the same repository. Each session starts on model and thinkingLevel when given; without model it defaults to this session's active model when the target machine can run it, otherwise that machine's first runnable favorite, else its project default. The owning machine refuses an explicit model or level it cannot run. Returns a batch id and one line per session, naming the model and thinking level it started on. Dispatching is not idempotent: poll progress with omp-ui_session_status instead of dispatching again. When a session you dispatched finishes its first run, omp-ui posts a Fleet result into this session and starts a turn, so you can end your turn instead of polling; a session that needs the user's answer posts a Fleet notice. Read ${DISPATCH_GUIDE_URI} for cross-repo and Plan-mode rules.`,
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "The first prompt each dispatched session runs." },
          title: { type: "string", description: "Session title; defaults to the prompt's first line." },
          project: {
            type: "string",
            description: projectDesc,
          },
          machines: {
            type: "array",
            items: { type: "string" },
            description: machinesDesc,
          },
          count: {
            type: "integer",
            minimum: 1,
            maximum: FLEET_BATCH_MAX,
            description: "Copies, one per machine; more than 1 always places automatically. Default 1.",
          },
          workspace: {
            type: "string",
            enum: ["worktree", "checkout"],
            description: "worktree (default for git projects) starts each session in a new git worktree; checkout uses the project directory itself. Omitting workspace on a single-copy non-git project automatically runs directly in the project directory.",
          },
          planMode: {
            type: "boolean",
            description: "true starts each session in read-only Plan mode; default false (Build mode).",
          },
          model: {
            type: "string",
            description:
              "Main model as a provider/id selector from the target machine's catalog. Omit to default to this session's active model when the target machine can run it, otherwise that machine's first runnable favorite, else its project default.",
          },
          thinkingLevel: {
            type: "string",
            description:
              "Main thinking level: one of the model's levels (such as low, medium, high) or auto. Omit to keep that machine's default.",
          },
          requires: {
            type: "array",
            items: { type: "string" },
            maxItems: FLEET_REQUIRES_MAX,
            description:
              'Optional capability requirements every target machine must satisfy: platform (linux, macos, windows), arch (x64, arm64), GPU (gpu, gpu:nvidia, gpu:apple, gpu:amd), detected toolchains (docker, podman, cuda, rocm, xcode, android-sdk, rust, go, python, node, bun), or machine tags (tag:<name> or bare tag).',
          },
          syncBase: {
            type: "string",
            enum: [...FLEET_SYNC_BASE_MODES],
            description:
              'Optional local git sync before remote worktree dispatch: "commit" (default when dispatching from a local git checkout: bundle missing local HEAD commits onto the target machine before creating its worktree), "commit-and-wip" (bundle local HEAD plus uncommitted working-tree changes as a snapshot commit without mutating the local checkout), or "none" (skip syncing and use the target machine\'s checkout as-is).',
          },
          autoProvision: {
            type: "boolean",
            description:
              "When true and the target fleet machine does not yet have the project checkout, allow cloning or bundling it under the target machine's declared project roots before dispatching.",
          },
        },
        required: ["prompt", "project"],
        additionalProperties: false,
      },
    },
    {
      name: status,
      loadMode: "discoverable",
      description:
        "Check status and summary of sessions started with omp-ui_session_dispatch (optionally waiting for a state change). " +
        "Reports machine, title, state (working, awaiting answer, idle, dormant), and the session summary once it is not working. Give exactly one of batchId or dispatchId from omp-ui_session_dispatch. Poll this instead of re-dispatching; with waitMs it waits for a working session to finish or change state before answering.",
      parameters: {
        type: "object",
        properties: {
          batchId: { type: "string" },
          dispatchId: { type: "string" },
          waitMs: {
            type: "integer",
            minimum: 0,
            maximum: FLEET_STATUS_WAIT_MAX_MS,
            description: "Wait up to this long for a working session to change state; default 0 answers at once.",
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: send,
      loadMode: "discoverable",
      description:
        "Send a queued or steering message to a session you started with omp-ui_session_dispatch. " +
        "Mode queue (default) delivers it after the session's current turn, or starts a turn when it is idle; mode steer delivers it into the running turn. Only the session that dispatched the work can send to it. A session waiting for the user's answer, held on an unreachable model, or in terminal mode refuses; a session that is not running resumes and receives the message first.",
      parameters: {
        type: "object",
        properties: {
          dispatchId: { type: "string", description: "The dispatchId omp-ui_session_dispatch reported." },
          message: { type: "string", description: `The message, at most ${FLEET_SEND_MAX} characters.` },
          mode: { type: "string", enum: ["queue", "steer"] },
        },
        required: ["dispatchId", "message"],
        additionalProperties: false,
      },
    },
    {
      name: stop,
      loadMode: "discoverable",
      description:
        "Abort the running turn of a session you started with omp-ui_session_dispatch. " +
        "Sends an abort into the child's running turn; answers idle when nothing is running and pending when the child did not confirm within its ack window. Refused while the child is waiting for the user's answer — only the user can answer it. Never touches the child's worktree, branch, or record; follow with omp-ui_session_settle to close the session.",
      parameters: {
        type: "object",
        properties: {
          dispatchId: { type: "string", description: "The dispatchId omp-ui_session_dispatch reported." },
        },
        required: ["dispatchId"],
        additionalProperties: false,
      },
    },
    {
      name: finish,
      loadMode: "discoverable",
      description:
        "Clean up a worktree session started with omp-ui_session_dispatch once its commits are already landed. " +
        "Removes its worktree, deletes its worktree branch and any fully merged branch it created there, and settles the session. By default the work must be in the branch the worktree was based on; when it landed somewhere else, declare that branch in landedOn — it is verified, never trusted. Only the session that dispatched the work can finish it. It never merges, pushes, or discards work: it refuses while the session is working, waiting for the user's answer, has uncommitted changes, or holds work its destination lacks — landed means merged in, or every ahead commit present as an equivalent patch (a rebased/cherry-picked landing counts; a multi-commit squash does not).",
      parameters: {
        type: "object",
        properties: {
          dispatchId: { type: "string", description: "The dispatchId omp-ui_session_dispatch reported." },
          landedOn: {
            type: "string",
            description:
              "Optional local branch the work already landed on when it is not the base branch (for example a release branch you merged into and pushed). Omit for the usual landing on the base.",
          },
        },
        required: ["dispatchId"],
        additionalProperties: false,
      },
    },
    {
      name: settle,
      loadMode: "discoverable",
      description:
        "Stop and settle a session you started with omp-ui_session_dispatch (preferred close path for checkout workspaces). " +
        "Its process stops and its row moves to Settled. Refused while the child is still working (stop it first), waiting for the user's answer, or mid-operation. For worktree children prefer omp-ui_session_finish, which also removes the worktree and merged branches.",
      parameters: {
        type: "object",
        properties: {
          dispatchId: { type: "string", description: "The dispatchId omp-ui_session_dispatch reported." },
        },
        required: ["dispatchId"],
        additionalProperties: false,
      },
    },
    {
      name: pull,
      loadMode: "discoverable",
      description:
        "Pull a remote dispatched session's worktree branch into the matching local repository checkout via git bundle. " +
        "Creates or fast-forwards a local branch (default fleet/<machine>/<branch>). Refuses to overwrite an existing divergent local branch and reports dirty file counts or submodule warnings.",
      parameters: {
        type: "object",
        properties: {
          dispatchId: { type: "string", description: "The dispatchId omp-ui_session_dispatch reported." },
          localBranch: {
            type: "string",
            description:
              "Optional local branch name to create or fast-forward (defaults to fleet/<machine>/<branch>).",
          },
          includeDirty: {
            type: "boolean",
            description:
              "When true, include the remote worktree's uncommitted changes via a temporary snapshot commit without touching the remote working tree; default false.",
          },
        },
        required: ["dispatchId"],
        additionalProperties: false,
      },
    },
  ];
}

/**
 * The local project tools (issues #1226, #1629, ADR-0099). Registered alongside
 * sessionTools whenever session dispatch is granted.
 */
function projectTools(opts: { sessions: boolean; routines: boolean }): RpcHostToolDefinition[] {
  const [list, add] = PROJECT_TOOLS;
  const consumers: string[] = [];
  if (opts.sessions) consumers.push("omp-ui_session_dispatch");
  if (opts.routines) consumers.push("omp-ui_routines_create");
  const consumerSuffix =
    consumers.length > 0
      ? ` Use the paths and repository keys with ${consumers.join(" or ")}.`
      : "";
  return [
    {
      name: list,
      loadMode: "essential",
      description:
        "List projects registered on this computer (with path, repository key or git-repo status, and provider readiness) plus repository keys available on ready joined fleet machines when remotes are configured." +
        consumerSuffix,
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: add,
      loadMode: "discoverable",
      description:
        "Register an existing local folder or clone a repository as an omp-ui project on this computer via user approval. " +
        "Verb register adds an existing folder (git repo or plain directory) by absolute path, and verb clone fetches an https or SSH URL (ADR-0099). omp-ui asks the user to approve each request, and for a clone where to save it, so the call waits for that answer. A refusal means do not add the project another way.",
      parameters: {
        type: "object",
        properties: {
          verb: { type: "string", enum: ["clone", "register"] },
          repositoryUrl: { type: "string", description: "clone only: https or SSH repository URL." },
          path: { type: "string", description: "register only: absolute directory path on this computer." },
        },
        required: ["verb"],
        additionalProperties: false,
      },
    },
  ];
}

/**
 * The remote fleet host management tools (issues #901, #905, #1400, #1629).
 * Registered only when session tools are granted, at least one remote instance
 * is configured, and either the session is a chat or fleetAgentHostTools is on.
 */
function fleetTools(opts: { projects: boolean }): RpcHostToolDefinition[] {
  const [machines, exec, execPoll, project, update] = FLEET_TOOLS;
  return [
    {
      name: machines,
      loadMode: "discoverable",
      description:
        "List this computer and every joined omp-ui fleet machine with status, resources, SSH info, toolchains, and projects. " +
        "Shows CPU and free memory, live sessions and running turns, and placement preference on each member. Each member also gets an ssh line (user@address where omp-ui holds no SSH keys; whether port 22 answered; platform; accepted project roots), a system line (OS and detected package managers, with off-PATH managers listed by absolute path), and a favorites line (fallback models when the dispatching session's model cannot run there), plus each ready machine's projects and repository keys. Use the names and keys with omp-ui_session_dispatch or omp-ui_fleet_* tools.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: exec,
      loadMode: "discoverable",
      description:
        "Run a non-interactive shell command on a joined remote fleet machine (inline up to 30 s, or detached up to 30 min). " +
        "By default the call waits up to 30 s and answers with the exit code and output. Set detach true for anything longer (package installs, toolchain or virtualenv setup): the member starts it detached under a 30 min cap and answers with an execId to poll with omp-ui_fleet_exec_poll. There is no stdin, so nothing may prompt. Use non-interactive flags (dnf -y, apt-get -y, zypper -n, pacman --noconfirm, brew with NONINTERACTIVE=1, winget --accept-source-agreements --accept-package-agreements --disable-interactivity, choco -y) and sudo -n where root is needed. sudo -n fails at once unless the member allows passwordless sudo; remote fleet exec never handles passwords. Linux and macOS members run /bin/sh -c; Windows members run PowerShell. Output is byte-capped per stream; this computer is refused (use your own tools there).",
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string", description: 'Machine nickname from omp-ui_fleet_machines; "this computer" is refused.' },
          command: {
            type: "string",
            description: `One shell command string (max ${FLEET_COMMAND_MAX} characters). The member runs it in its own shell.`,
          },
          cwd: { type: "string", description: "Working directory on the member; defaults to its user's home." },
          timeoutMs: {
            type: "integer",
            minimum: 100,
            maximum: FLEET_DETACHED_EXEC_TIMEOUT_MS,
            description: "Shorten the member's cap (30 s, or 30 min with detach); cannot extend it.",
          },
          detach: {
            type: "boolean",
            description: "Start a detached exec (30 min cap) and answer with an execId instead of waiting.",
          },
        },
        required: ["machine", "command"],
        additionalProperties: false,
      },
    },
    {
      name: execPoll,
      loadMode: "discoverable",
      description:
        "Poll or cancel a detached remote shell command started with omp-ui_fleet_exec. " +
        "Waits up to waitMs for it to finish, then answers with its state (running, exited, timed out, cancelled, revoked), exit code, and output: the last 4 KiB per stream while running, up to 64 KiB once finished. While it runs, poll again; never start the same command twice. revoked means the member's owner revoked your peer access and the process was killed.",
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string" },
          execId: { type: "string" },
          cancel: { type: "boolean", description: "Kill the process and its whole tree." },
          waitMs: {
            type: "integer",
            minimum: 0,
            maximum: FLEET_EXEC_POLL_WAIT_MAX_MS,
            description: "How long to wait for it to finish; default 25000.",
          },
        },
        required: ["machine", "execId"],
        additionalProperties: false,
      },
    },
    {
      name: project,
      loadMode: "discoverable",
      description:
        "Clone an HTTPS repo or register an existing folder under a remote fleet machine's declared project roots. " +
        `Verb clone clones an https repository URL into a root; verb register adds an existing folder (git repo or plain directory) under one. Refuses "this computer"${opts.projects ? " (use omp-ui_project_add for this computer)" : ""}. Refusals come back as text with the reason. To provision a member with a repository https clone cannot reach (private, SSH-only remote) or that needs setup: ssh -o BatchMode=yes to the user@address omp-ui_fleet_machines lists, git clone into one of its project roots, run the repository's own setup inside the clone (npm install, python -m venv, ...; a Windows member's ssh shell is cmd or PowerShell), then call register with that folder's absolute path exactly as the root is listed.`,
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string", description: 'Remote machine nickname from omp-ui_fleet_machines; "this computer" is refused.' },
          verb: { type: "string", enum: ["clone", "register"] },
          repositoryUrl: { type: "string", description: "clone only: https URL, no credentials." },
          path: { type: "string", description: "register only: absolute folder path under a declared root on that fleet member." },
        },
        required: ["machine", "verb"],
        additionalProperties: false,
      },
    },
    {
      name: update,
      loadMode: "discoverable",
      description:
        "Check, stage, or arm updates for a remote fleet machine's omp binary or omp-ui install. " +
        "Refuses this computer, which updates itself from Settings → Updates. The member does all machine work on itself from its own network: nothing is shipped across the fleet socket. action check answers what the member runs now and what it could move to; action update installs the newest (or `version`) omp binary into the member's managed path — it takes effect for sessions started afterwards, never running ones — or stages an omp-ui update on that machine; action apply arms a staged omp-ui update so it applies at that machine's next natural quit, never by restarting it out from under its work. A refused call answers why as text. An accepted update starts a maintenance job: poll with this same tool (same arguments) — it answers the job's state, progress, and outcome. Do not start the same update twice.",
      parameters: {
        type: "object",
        properties: {
          machine: { type: "string", description: 'Machine nickname from omp-ui_fleet_machines; "this computer" is refused.' },
          target: { type: "string", enum: ["omp", "app"], description: "Which version to move: the member's omp binary or its own omp-ui install." },
          action: { type: "string", enum: ["check", "update", "apply"] },
          version: {
            type: "string",
            description: "Optional exact omp release for action update (e.g. 18.13.1); omit for latest.",
          },
        },
        required: ["machine", "target", "action"],
        additionalProperties: false,
      },
    },
  ];
}

function swarmCoordinatorTool(): RpcHostToolDefinition {
  return {
    name: SWARM_COORDINATOR_TOOL_NAME,
    loadMode: "essential",
    description:
      "Manage the active omp-ui swarm (coordinator only). Actions: " +
      "add_member (spawn a named worker or verifier; idempotent on handle; workers default to isolated git worktrees, verifiers to shared checkout; returns immediately once spawn is accepted), " +
      "set_model (swap model/thinkingLevel on an idle, dormant, or paused member; refuses busy members; moving a paused member returns it to waiting without replaying withheld mentions — re-mention it on the board to resume), " +
      "remove_member (retire a member; verifies worktree work is landed before removing its worktree and refuses if unlanded commits or dirty changes remain), " +
      "status (compact roster, spend, wake budget, unread count, and approval/paused state; optional waitMs long-polls up to 45000 ms and returns early on any board post or member state change), " +
      "models (list ranked catalog models with thinking efforts and roster/role-default/favorite tags; supports provider, excludeProvider, query, and limit filters), " +
      "title (set a new single-line swarm title up to 80 characters and lock it against auto-titling), " +
      "close (post final summary, fence future wakes, settle workers, clean up already-landed worker worktrees, and preserve/report any unlanded worktrees).",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["add_member", "set_model", "remove_member", "status", "models", "title", "close"],
          description: "Swarm lifecycle action.",
        },
        handle: {
          type: "string",
          pattern: "^@?[a-z][a-z0-9-]{0,31}$",
          description: "Member handle slug (add_member, set_model, remove_member).",
        },
        group: {
          type: "string",
          pattern: "^[a-z][a-z0-9-]{0,31}$",
          description: "Optional group slug for add_member (e.g. fix).",
        },
        role: {
          type: "string",
          enum: ["worker", "verifier"],
          description: "Member role for add_member.",
        },
        brief: {
          type: "string",
          description: "Initial task brief posted to the board for add_member.",
        },
        workspace: {
          type: "string",
          enum: ["worktree", "shared"],
          description: 'Workspace mode for add_member; defaults to "worktree" for worker and "shared" for verifier.',
        },
        model: {
          type: "string",
          description:
            "Optional model selector provider/id for add_member (omitting uses the configured role default, then project default) or set_model (omitting for a non-coordinator copies @coordinator's active model).",
        },
        thinkingLevel: {
          type: "string",
          description: "Optional thinking level (low, medium, high, auto) for add_member or set_model.",
        },
        machine: {
          type: "string",
          description:
            'Optional target fleet machine nickname or "this computer" for add_member. Omit to run on this computer (or auto-place when requires is set).',
        },
        requires: {
          type: "array",
          items: { type: "string" },
          maxItems: FLEET_REQUIRES_MAX,
          description:
            'Optional capability requirements the target machine must satisfy for add_member (platform, arch, gpu, gpu:<vendor>, toolchain, or machine tag).',
        },
        landedOn: {
          type: "string",
          description: "Optional local branch the member's worktree commits already landed on (remove_member, close).",
        },
        preserveWorktree: {
          type: "boolean",
          description:
            "For remove_member: when true, retire the member while preserving its worktree on disk for manual finish.",
        },
        summary: {
          type: "string",
          description: "Final summary posted when closing the swarm (close).",
        },
        waitMs: {
          type: "integer",
          minimum: 0,
          maximum: 45000,
          description:
            "Optional long-poll wait in milliseconds for action: status (0-45000). Returns early on any board post, member state change, pause, or close.",
        },
        provider: {
          type: "string",
          description: "Optional exact provider filter for action: models.",
        },
        excludeProvider: {
          type: "string",
          description: "Optional provider to exclude for action: models.",
        },
        query: {
          type: "string",
          description: "Optional case-insensitive substring filter on provider/id or model name for action: models.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 40,
          description: "Optional maximum number of candidate models to return for action: models (1-40).",
        },
        title: {
          type: "string",
          description: "New swarm title for action: title.",
        },
      },
    },
  };
}

function swarmPostTool(): RpcHostToolDefinition {
  return {
    name: SWARM_POST_TOOL_NAME,
    loadMode: "essential",
    description:
      "Post a numbered update to the swarm's shared append-only board and wake mentioned members. " +
      "Targets accept handle, group:<name>, or all (leading @ stripped). Mention only members who need to act. " +
      `Body must be non-empty and at most ${SWARM_LIMITS.maxPostBodyBytes} UTF-8 bytes.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["to", "body"],
      properties: {
        to: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: { type: "string" },
          description: 'Recipient targets: member handles, "group:<name>", or "all".',
        },
        body: {
          type: "string",
          description: "Markdown message body.",
        },
        postId: {
          type: "string",
          maxLength: 128,
          description: "Optional idempotency key to prevent duplicate posts on retries.",
        },
      },
    },
  };
}

function swarmReadTool(): RpcHostToolDefinition {
  return {
    name: SWARM_READ_TOOL_NAME,
    loadMode: "essential",
    description:
      "Read a bounded page of posts from the swarm board together with the current roster summary and unread count. " +
      `Advances your read cursor to the highest returned post seq (default limit ${SWARM_LIMITS.defaultReadLimit}, max ${SWARM_LIMITS.maxReadLimit}).`,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        sinceSeq: {
          type: "integer",
          minimum: 0,
          description: "Return posts strictly newer than this sequence number.",
        },
        from: {
          type: "string",
          description: "Optional sender handle filter.",
        },
        to: {
          type: "string",
          description: "Optional target handle/group filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: SWARM_LIMITS.maxReadLimit,
          description: `Maximum posts to return (1..${SWARM_LIMITS.maxReadLimit}).`,
        },
      },
    },
  };
}

function planAskPlannerTool(): RpcHostToolDefinition {
  return {
    name: PLAN_ASK_PLANNER_TOOL_NAME,
    loadMode: "essential",
    description:
      "Ask the linked planning session a clarifying question when you encounter an ambiguity or conflict in the plan. " +
      "After calling this tool, end your turn and wait for the planner's answer to arrive.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["question"],
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: 4000,
          description: "The specific clarifying question for the planner.",
        },
        context: {
          type: "string",
          maxLength: 4000,
          description: "Optional relevant file paths, snippets, or findings.",
        },
      },
    },
  };
}

function planSendBuilderTool(): RpcHostToolDefinition {
  return {
    name: PLAN_SEND_BUILDER_TOOL_NAME,
    loadMode: "essential",
    description:
      "Send an answer or required implementation fixes to the linked build session and wake it. " +
      "Use only to answer the builder's question or report concrete unmet plan requirements, broken tests, or defects.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["message"],
      properties: {
        message: {
          type: "string",
          minLength: 1,
          maxLength: 8000,
          description: "Clear answer or specific required revisions for the builder.",
        },
      },
    },
  };
}

function planReviewCompleteTool(): RpcHostToolDefinition {
  return {
    name: PLAN_REVIEW_COMPLETE_TOOL_NAME,
    loadMode: "essential",
    description:
      "Conclude the linked plan review loop and notify the user. " +
      "Use status 'approved' when the implementation satisfies the plan, or 'needs-human' when human input or intervention is required.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["status", "summary"],
      properties: {
        status: {
          type: "string",
          enum: ["approved", "needs-human"],
          description: "Final review outcome.",
        },
        summary: {
          type: "string",
          minLength: 1,
          maxLength: 4000,
          description: "Concise summary of verification findings or remaining issues.",
        },
      },
    },
  };
}

/**
 * A well-formed host URI: lowercase `scheme://resource`. omp hands over the
 * resolved `InternalUrl.href`, so parsing is textual here. Null unless the
 * url parses with a scheme matching omp's own scheme grammar.
 */
export function parseHostUrl(url: string): { scheme: string; resource: string } | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/s.exec(url);
  if (match === null) return null;
  return { scheme: match[1] as string, resource: match[2] as string };
}

function secretExecTool(): RpcHostToolDefinition {
  return {
    name: SECRET_EXEC_TOOL_NAME,
    loadMode: "essential",
    description:
      "Run one local command (argv array, shell: false — no shell interpretation) with a secret injected by omp-ui via child stdin or a single validated environment variable. " +
      "The user enters the secret on an omp-ui confirmation card; never pass secrets in arguments. " +
      "Secrets never enter the model context or transcript, are never returned in tool output, cannot be read from bash/eval, and live only in memory for this session until settled or revoked. " +
      "A kept secret is reused without a confirmation card for the session.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "argv", "deliver"],
      properties: {
        name: {
          type: "string",
          pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$",
          description: "Short non-sensitive label for this secret within the current session (e.g. prod-deploy-token, sudo-password).",
        },
        reason: {
          type: "string",
          maxLength: SECRET_REASON_MAX_CHARS,
          description: "Brief explanation shown to the user on the confirmation card.",
        },
        argv: {
          type: "array",
          minItems: 1,
          maxItems: SECRET_EXEC_MAX_ARGV,
          items: { type: "string" },
          description: "Exact executable and argument vector executed directly with shell: false (never a shell string).",
        },
        cwd: {
          type: "string",
          description: "Optional working directory (absolute or relative to the session cwd).",
        },
        deliver: {
          description:
            'Where to inject the secret: "stdin" (default newline appended), { stdin: true, appendNewline?: boolean }, or { env: "ENV_VAR_NAME" }.',
          oneOf: [
            { type: "string", enum: ["stdin"] },
            {
              type: "object",
              additionalProperties: false,
              required: ["stdin"],
              properties: {
                stdin: { type: "boolean" },
                appendNewline: { type: "boolean" },
              },
            },
            {
              type: "object",
              additionalProperties: false,
              required: ["env"],
              properties: {
                env: { type: "string", pattern: "^[A-Z_][A-Z0-9_]{0,127}$" },
              },
            },
          ],
        },
        timeoutMs: {
          type: "integer",
          minimum: 100,
          maximum: SECRET_EXEC_MAX_TIMEOUT_MS,
          description: `Execution timeout in milliseconds (default 30000, max ${SECRET_EXEC_MAX_TIMEOUT_MS}).`,
        },
      },
    },
  };
}

function secretHttpTool(): RpcHostToolDefinition {
  return {
    name: SECRET_HTTP_TOOL_NAME,
    loadMode: "essential",
    description:
      "Perform one HTTPS request from omp-ui with a secret injected into a single HTTP request header (redirects are never followed). " +
      "The user enters the secret on an omp-ui confirmation card; never pass secrets in arguments, URLs, or headers. " +
      "Secrets never enter the model context or transcript, are never returned in tool output, cannot be read from bash/eval, and live only in memory for this session until settled or revoked. " +
      "A kept secret is reused without a confirmation card for the session.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "method", "url", "inject"],
      properties: {
        name: {
          type: "string",
          pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$",
          description: "Short non-sensitive label for this secret within the current session; pinned to the target origin once held.",
        },
        reason: {
          type: "string",
          maxLength: SECRET_REASON_MAX_CHARS,
          description: "Brief explanation shown to the user on the confirmation card.",
        },
        method: {
          type: "string",
          enum: [...SECRET_HTTP_METHODS],
          description: "HTTP method.",
        },
        url: {
          type: "string",
          description: "Target https:// URL with no embedded userinfo.",
        },
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional non-secret request headers; must not collide with inject.header.",
        },
        inject: {
          type: "object",
          additionalProperties: false,
          required: ["header"],
          properties: {
            header: {
              type: "string",
              description: 'HTTP header name to inject the secret into (e.g. "Authorization", "X-API-Key").',
            },
            prefix: {
              type: "string",
              maxLength: SECRET_INJECT_PREFIX_MAX_CHARS,
              description: 'Optional prefix prepended before the secret value (e.g. "Bearer ").',
            },
          },
        },
        body: {
          type: "string",
          description: "Optional UTF-8 request body (not allowed on GET/HEAD).",
        },
        timeoutMs: {
          type: "integer",
          minimum: 100,
          maximum: SECRET_HTTP_MAX_TIMEOUT_MS,
          description: `Request timeout in milliseconds (default 30000, max ${SECRET_HTTP_MAX_TIMEOUT_MS}).`,
        },
      },
    },
  };
}

// Registration commands — the capabilitiesMessage() idiom: they ride
// `initialCommands` exactly once per process, on fresh spawn and resume
// alike, and both registrations persist across session switches. Fixed ids
// so spawn tests can assert them.

export function setHostUriSchemesCommand(
  id = "omp-ui-host-uri-1",
  opts: HostUriSchemeOptions = {},
): object {
  return { id, type: "set_host_uri_schemes", schemes: [hostUriSchemeDefinition(opts)] };
}

export function setHostToolsCommand(
  opts: HostToolOptions = { vault: false, sessions: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false, secrets: false },
  id = "omp-ui-host-tools-1",
): object {
  return { id, type: "set_host_tools", tools: hostToolsDefinition(opts) };
}

// Inbound frame parsers. Tolerant like every other frame parser here: only
// `type`-matched frames with a string `id` parse; argument internals stay
// `unknown` until a handler narrows them.

export interface HostToolCall {
  id: string;
  toolCallId: string | null;
  toolName: string;
  args: unknown;
}

export function parseHostToolCall(frame: unknown): HostToolCall | null {
  if (typeof frame !== "object" || frame === null) return null;
  const record = frame as Record<string, unknown>;
  if (record.type !== "host_tool_call" || typeof record.id !== "string") return null;
  return {
    id: record.id,
    toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : null,
    toolName: typeof record.toolName === "string" ? record.toolName : "",
    args: record.arguments,
  };
}

/** The pending request id omp has abandoned; the host must NOT answer it. */
export function parseHostToolCancel(frame: unknown): string | null {
  if (typeof frame !== "object" || frame === null) return null;
  const record = frame as Record<string, unknown>;
  if (record.type !== "host_tool_cancel" || typeof record.id !== "string") return null;
  return typeof record.targetId === "string" ? record.targetId : null;
}

export interface HostUriRequest {
  id: string;
  operation: "read" | "write";
  url: string;
  content: string | undefined;
}

export function parseHostUriRequest(frame: unknown): HostUriRequest | null {
  if (typeof frame !== "object" || frame === null) return null;
  const record = frame as Record<string, unknown>;
  if (record.type !== "host_uri_request" || typeof record.id !== "string") return null;
  if (record.operation !== "read" && record.operation !== "write") return null;
  if (typeof record.url !== "string") return null;
  return {
    id: record.id,
    operation: record.operation,
    url: record.url,
    content: typeof record.content === "string" ? record.content : undefined,
  };
}

export function parseHostUriCancel(frame: unknown): string | null {
  if (typeof frame !== "object" || frame === null) return null;
  const record = frame as Record<string, unknown>;
  if (record.type !== "host_uri_cancel" || typeof record.id !== "string") return null;
  return typeof record.targetId === "string" ? record.targetId : null;
}

// Result builders. Every tool result — success or error — carries
// `result.content` as an array: omp's `isRpcHostToolResult` guard rejects a
// success frame without it, and the error text joins into the rejection OMP
// surfaces to the model. The return type is structurally an RpcFrame without
// importing one: this module stays node-free (ADR-0002, web build).
export type HostResultFrame = {
  [key: string]: unknown;
  type: "host_tool_result" | "host_uri_result";
  id: string;
};

export type HostToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export function hostToolResult(
  id: string,
  content: HostToolContent[],
  details: Record<string, unknown>,
  isError = false,
): HostResultFrame {
  return {
    type: "host_tool_result",
    id,
    ...(isError ? { isError: true } : {}),
    result: { content, details },
  };
}

export function hostToolTextResult(id: string, text: string): HostResultFrame {
  return {
    type: "host_tool_result",
    id,
    result: { content: [{ type: "text", text }] },
  };
}

export function hostToolErrorResult(id: string, text: string): HostResultFrame {
  return {
    type: "host_tool_result",
    id,
    isError: true,
    result: { content: [{ type: "text", text }] },
  };
}

export type HostUriContentType = "text/plain" | "text/markdown" | "application/json";

export function hostUriReadResult(
  id: string,
  content: string,
  contentType: HostUriContentType,
): HostResultFrame {
  return { type: "host_uri_result", id, content, contentType };
}

export function hostUriOkResult(id: string): HostResultFrame {
  return { type: "host_uri_result", id };
}

export function hostUriErrorResult(id: string, message: string): HostResultFrame {
  return { type: "host_uri_result", id, isError: true, error: message };
}

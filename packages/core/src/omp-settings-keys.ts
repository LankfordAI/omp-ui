// The omp settings allowlist. Pure — zero imports — because the renderer
// imports it directly via the @omp-ui/core/omp-settings-keys subpath, exactly
// like plan.ts and advisor-stats.ts. The reading and writing half lives in
// omp-settings.ts (node:child_process, main process only) and consumes these
// same constants, so the page's grouping and the write allowlist can never
// drift.

export interface OmpSettingGroup {
  title: string;
  description?: string;
  keys: readonly string[];
}

/** Memory settings live on their own settings page but share the core allowlist. */
export const MEMORY_SETTING_GROUP: OmpSettingGroup = {
  title: "Memory",
  description:
    "Mnemopi gives sessions durable recall. per-project-tagged writes project-local " +
    "and recalls project + global. Backend changes apply to sessions started afterwards.",
  keys: [
    "memory.backend",
    "mnemopi.scoping",
    "mnemopi.autoRecall",
    "mnemopi.autoRetain",
    "mnemopi.noEmbeddings",
    // omp 18.20–18.22 (issue #1206): judge-gated relevance filtering of
    // auto-recalled memories (tri-state auto|on|off, off by default), and the
    // two asymmetric-embedder knobs — a recall-query text prefix for
    // instruction-tuned embedders, and sending `input_type` with embedding
    // requests. Plain rows through the generic SettingControl; upstream shows
    // them only while the mnemopi backend is active, and the existing per-key
    // "skip keys omp does not publish" rule covers the binary skew.
    "mnemopi.recallRelevance",
    "mnemopi.embeddingQueryPrefix",
    "mnemopi.embeddingInputType",
    // omp 19.5.1 (issue #1729): number row for the minimum cosine similarity
    // of vector-only recall. Overrides MNEMOPI_DENSE_MIN_COSINE and the
    // per-model default (0.5 for Qwen3/Harrier, previously 0.65). Older
    // binaries publish no key, so the existing per-key "skip keys omp does
    // not publish" rule hides the row.
    "mnemopi.denseMinCosine",
    "autolearn.enabled",
    // omp's hindsight global-scope gate (omp 18.16.0, issue #1033): a plain
    // boolean, off by default; upstream shows it only when the hindsight
    // backend is active. It renders through the generic SettingControl row.
    // An older binary publishes no key, so readOmpSettings emits no row — the
    // existing per-key "skip keys omp does not publish" rule covers the skew.
    "hindsight.globalScope",
    // omp 19.4.1 (issue #1511): token budget for one hindsight mental model.
    // Unset on a fresh config; plain number row.
    "hindsight.mentalModelMaxTokens",
  ],
};

/**
 * The web_search routing keys. Allowlisted but NOT in OMP_SETTING_GROUPS: an array-valued
 * setting renders as a read-only JSON span on the omp page (rows.tsx), so the Providers page
 * carries a dedicated closed select for webSearchOrder instead. webSearchExclude has no editor
 * here — it is read only to warn when a chosen provider is one omp will always skip.
 * These are the LEGACY binding: allowlisted so pre-18.2.x binaries stay readable and
 * writable. On modern omp the Providers page binds the same control to the `web` role of
 * OMP_MODEL_ROLES_KEY instead (ADR-0036); nothing is written to these keys unless the
 * snapshot still publishes them.
 */
export const WEB_SEARCH_SETTING_GROUP: OmpSettingGroup = {
  title: "Web search",
  keys: ["providers.webSearchOrder", "providers.webSearchExclude"],
};

/**
 * The /share targets. Allowlisted but NOT in OMP_SETTING_GROUPS: the
 * first-share privacy dialog reads the effective values; the omp page
 * shows no duplicate row, and no omp-ui surface writes these keys.
 */
export const SHARE_SETTING_GROUP: OmpSettingGroup = {
  title: "Share",
  keys: ["share.store", "share.serverUrl", "share.redactSecrets"],
};

/**
 * The per-model compaction thresholds (omp 18.8.8, issue #831). Allowlisted
 * but NOT in OMP_SETTING_GROUPS: `modelThresholds` is a record and would
 * render as a read-only JSON span (rows.tsx); the HUD reads both keys purely
 * to draw the notch, and no omp-ui surface writes them.
 */
export const COMPACTION_MODEL_THRESHOLD_SETTING_GROUP: OmpSettingGroup = {
  title: "Compaction model thresholds",
  keys: ["compaction.modelThresholds", "compaction.modelThresholdsEnabled"],
};

/**
 * Extra instruction files loaded beside the usual context file
 * (omp 18.8.8, issue #837). Allowlisted but NOT in OMP_SETTING_GROUPS:
 * an array value renders as a read-only JSON span there (rows.tsx), so
 * ContextFilesSection owns the editable row on the omp page.
 */
export const CONTEXT_FILES_EXTRA_KEY = "contextFiles.extra";
export const CONTEXT_FILES_SETTING_GROUP: OmpSettingGroup = {
  title: "Context files",
  keys: [CONTEXT_FILES_EXTRA_KEY],
};

/**
 * Folders where every read, write, edit, search, or command asks for an
 * explicit approval in every approval mode, yolo included (omp 18.13.1,
 * issue #951). Allowlisted but NOT in OMP_SETTING_GROUPS: an array renders
 * as a read-only JSON span in the generic row (rows.tsx), so
 * RestrictedFoldersSection owns the editable row. Global-only: omp marks the
 * key `restrictedFoldersNotProject`.
 */
export const RESTRICTED_FOLDERS_KEY = "tools.restrictedFolders";
export const RESTRICTED_FOLDERS_SETTING_GROUP: OmpSettingGroup = {
  title: "Restricted folders",
  keys: [RESTRICTED_FOLDERS_KEY],
};

/**
 * The privacy keys. Allowlisted but NOT in OMP_SETTING_GROUPS: the Providers
 * page renders its own switch for the telemetry opt-out (issue #670), so the
 * omp page shows no duplicate row for it. Allowlisted so the write boundary
 * covers the key; readOmpSettings' per-entry rule hides it on binaries that
 * do not publish it (omp < 18.4.0).
 */
export const OMP_TELEMETRY_EXPORT_KEY = "telemetry.otlpExportEnabled";
export const PRIVACY_SETTING_GROUP: OmpSettingGroup = {
  title: "Privacy",
  keys: [OMP_TELEMETRY_EXPORT_KEY],
};

/**
 * The subagent model override record (ADR-0031). Allowlisted but NOT in
 * OMP_SETTING_GROUPS: a record renders as a read-only JSON span on the omp
 * page (rows.tsx), so the page's "Subagent models" section carries one row
 * per agent instead, editing at the Global or Project layer explicitly.
 */
export const OMP_SUBAGENT_MODELS_KEY = "task.agentModelOverrides";
export const SUBAGENT_MODEL_SETTING_GROUP: OmpSettingGroup = {
  title: "Subagent models",
  keys: [OMP_SUBAGENT_MODELS_KEY],
};

/**
 * The subagent fan-out cap. Allowlisted but NOT in OMP_SETTING_GROUPS: a
 * plain group row commits through `omp config set`, which is Global-only by
 * construction, so the page's dedicated "Subagent concurrency" section edits
 * this key at the Global or Project layer explicitly instead (a row would be
 * a Global-only duplicate).
 */
export const OMP_MAX_CONCURRENCY_KEY = "task.maxConcurrency";
export const SUBAGENT_CONCURRENCY_SETTING_GROUP: OmpSettingGroup = {
  title: "Subagent concurrency",
  keys: [OMP_MAX_CONCURRENCY_KEY],
};

/**
 * The tool-approval tier (issue #681, ADR-0038). Allowlisted but NOT in
 * OMP_SETTING_GROUPS: omp publishes no `options` for this key, so the generic
 * row would render the enum as free text — the page's dedicated "Tool
 * approval" section renders a select and edits the Global or Project layer
 * explicitly instead (the Subagent concurrency pattern).
 */
export const APPROVAL_SETTING_KEY = "tools.approvalMode";
export const APPROVAL_SETTING_GROUP: OmpSettingGroup = {
  title: "Tool approval",
  keys: [APPROVAL_SETTING_KEY],
};

/**
 * omp's per-tool approval policy record, `tools.approval`, and the one entry
 * omp-ui edits in it: `computer.control` (omp 18.14.0, issue #976), which
 * answers the computer tool's foreground-control requests — `allow` or `deny`
 * without prompting, absent = ask. Allowlisted but NOT in OMP_SETTING_GROUPS:
 * the record is REPLACE-not-merge on `omp config set` and omp writes the dotted
 * entry name as one literal key (verified), so ComputerControlSection spreads
 * the whole global record back — the generic row would clobber sibling
 * per-tool policies.
 */
export const TOOL_APPROVAL_POLICIES_KEY = "tools.approval";
export const COMPUTER_CONTROL_POLICY = "computer.control";
export const TOOL_APPROVAL_POLICIES_SETTING_GROUP: OmpSettingGroup = {
  title: "Computer control",
  keys: [TOOL_APPROVAL_POLICIES_KEY],
};

/**
 * omp's per-session spend caps (omp 18.13.0, issue #952): positive USD
 * amounts; omp warns once at warnCost and stops sending model requests at
 * maxCost, subagents included. Allowlisted but NOT in OMP_SETTING_GROUPS: the
 * page's dedicated "Spend caps" section edits both keys at the Global or
 * Project layer and can clear them — a generic row is Global-only and cannot
 * unset a value.
 */
export const SESSION_WARN_COST_KEY = "session.warnCost";
export const SESSION_MAX_COST_KEY = "session.maxCost";
export const SPEND_CAP_SETTING_GROUP: OmpSettingGroup = {
  title: "Spend caps",
  keys: [SESSION_WARN_COST_KEY, SESSION_MAX_COST_KEY],
};

/**
 * omp's Codex realtime voice timbre (#802) and the two local-speech rates
 * (omp 18.8.7, issue #836). Allowlisted but NOT in OMP_SETTING_GROUPS: the
 * page's dedicated "Live voice" section renders the enum select, the sample
 * playback (issue #813), and the speed rows, so the generic loop would show
 * duplicate rows.
 */
/** omp 19.8.2 (issue #1827): enum auto|codex|stencil choosing the /live
 *  voice backend (auto uses Codex login else Stencil Cloud; live.endpoint
 *  overrides it). Options ride in from `omp config list` via parseEnumOptions. */
export const LIVE_PROVIDER_SETTING_KEY = "live.provider";
export const LIVE_MODEL_SETTING_KEY = "live.model";
export const LIVE_VOICE_SETTING_KEY = "live.voice";
/** omp 19.4.1 (issue #1511): vocalize through the cloud speech models in
 *  modelRoles.speech instead of local Phonon. Boolean row in the same
 *  dedicated section. */
export const SPEECH_CLOUD_SETTING_KEY = "speech.cloud";
export const SPEECH_SPEED_SETTING_KEY = "speech.speed";
export const TTS_LOCAL_SPEED_SETTING_KEY = "tts.localSpeed";
/** omp 19.4.3 (issue #1576, upstream #21221): enum off|idle|display holding a
 *  sleep-prevention assertion for the whole connected /live call (manual
 *  locking is unaffected). Rendered in the same dedicated section as the voice
 *  rows; its options ride in from `omp config list` via parseEnumOptions. */
export const LIVE_SLEEP_PREVENTION_SETTING_KEY = "live.sleepPrevention";
/** omp 19.7.0 (issue #1765): live voice device and microphone processing
 *  settings, rendered in the dedicated Live voice section. The two device ids
 *  are strings; empty uses the system default. The three processing toggles
 *  are plain booleans. */
export const LIVE_INPUT_DEVICE_KEY = "live.inputDevice";
export const LIVE_OUTPUT_DEVICE_KEY = "live.outputDevice";
export const LIVE_ECHO_CANCELLATION_KEY = "live.echoCancellation";
export const LIVE_NOISE_SUPPRESSION_KEY = "live.noiseSuppression";
export const LIVE_AUTO_GAIN_KEY = "live.autoGain";
/** omp 19.8.6 (issue #1853, upstream #23409): minutes of inactivity before
 *  /live auto-stops (default 10; 0 keeps calls open). Numeric row in the
 *  dedicated Live voice section. */
export const LIVE_IDLE_STOP_MINUTES_KEY = "live.idleStopMinutes";
export const LIVE_VOICE_SETTING_GROUP: OmpSettingGroup = {
  title: "Live voice",
  keys: [
    LIVE_PROVIDER_SETTING_KEY,
    LIVE_MODEL_SETTING_KEY,
    LIVE_VOICE_SETTING_KEY,
    SPEECH_CLOUD_SETTING_KEY,
    SPEECH_SPEED_SETTING_KEY,
    TTS_LOCAL_SPEED_SETTING_KEY,
    LIVE_SLEEP_PREVENTION_SETTING_KEY,
    LIVE_INPUT_DEVICE_KEY,
    LIVE_OUTPUT_DEVICE_KEY,
    LIVE_ECHO_CANCELLATION_KEY,
    LIVE_NOISE_SUPPRESSION_KEY,
    LIVE_AUTO_GAIN_KEY,
    LIVE_IDLE_STOP_MINUTES_KEY,
  ],
};

/** The shared-work guard for the bash tool (omp 18.8.7, issue #832); scoped to
 *  shared checkouts, with discards in linked worktrees saved on
 *  refs/omp/discarded, since omp 18.14 (issue #973). */
export const BASH_GIT_GUARD_KEY = "bash.gitGuard";

/** Git safety for the bash tool. Plain boolean row; the worktree default
 *  lives in git-guard-overlay.ts, so an unconfigured worktree session boots
 *  guarded while an explicit user value always wins. (`bash.reapBackground`
 *  was a member until omp 19.4.10 removed the key — issue #1670.) */
export const GIT_SETTING_GROUP: OmpSettingGroup = {
  title: "Git",
  keys: [BASH_GIT_GUARD_KEY],
};

/** The exact-interpreter override; "" means "let omp discover one" (issue #671). */
export const PYTHON_INTERPRETER_KEY = "python.interpreter";

/** Apply model override for `edit.mode = "magic"`; "" falls back to the `smol` role (issue #1273). */
export const EDIT_MAGIC_MODEL_KEY = "edit.magic.model";

/** Binary Ninja install directory override; "" auto-detects (issue #1275). */
export const BINJA_INSTALL_DIR_KEY = "binja.installDir";

/** Text before omp's live terminal title; "" (the default) puts no prefix
 *  (omp 19.4.3, issue #1576). Exported so rows.tsx can list it among the
 *  string keys whose empty draft is a real clear, not a no-op. */
export const TUI_TITLE_PREFIX_KEY = "tui.titlePrefix";

/**
 * Sharpshooter decision extraction (omp 18.12.0, issue #887). The shortest
 * prompt an exchange must reach before Sharpshooter extracts decisions from
 * it; lower fires more eagerly. A plain number row in the generic group loop.
 */
export const SHARPSHOOTER_SETTING_GROUP: OmpSettingGroup = {
  title: "Sharpshooter",
  description:
    "Shortest prompt length Sharpshooter extracts session decisions from; lower fires more eagerly.",
  keys: ["sharpshooter.minPromptLength"],
};

/**
 * The status line's per-segment options record (omp 18.11.3 / 18.12.0, issue
 * #887). Allowlisted but NOT in OMP_SETTING_GROUPS: it is a record whose
 * nested `pi.showProfile` flag the omp page edits by spread-merge — a raw
 * record write is REPLACE-not-merge (verified), so the generic JSON row
 * would clobber sibling segment options. StatusLineSection renders it.
 */
export const STATUS_LINE_SEGMENT_OPTIONS_KEY = "statusLine.segmentOptions";
export const STATUS_LINE_SETTING_GROUP: OmpSettingGroup = {
  title: "Status line",
  keys: [STATUS_LINE_SEGMENT_OPTIONS_KEY],
};

/**
 * The paused providers the user turned back on (omp 18.19+, issue #1206).
 * Allowlisted but NOT in OMP_SETTING_GROUPS: an array renders as a read-only
 * JSON span there (rows.tsx), so UnpausedProvidersSection owns the editable
 * row. Global-only: omp reads only operator layers for this key
 * (`cfgOperatorUnpausedProviders`; a project config cannot unpause a provider,
 * verified upstream v18.22.0 `config/model-settings.ts`), and its own editor
 * carries the same restriction (`unpausedProvidersNotProject`).
 *
 * The choices are the providers omp's auth rules pause (`disabled "<reason>"`
 * in the catalog's auth stratum). `omp config list` publishes no option list
 * for this array, so the roster is curated here the way OMP_MODEL_ROLE_IDS is:
 * transcribed from upstream v18.22.0 `packages/catalog/src/compat/rules/auth/`
 * with each pause reason verbatim — the reason IS the risk acceptance omp's
 * editor makes the user read before re-enabling a provider. An id this list
 * does not name but the stored array holds still renders (remove-only), so an
 * omp that pauses a new provider loses no escape hatch.
 */
export const UNPAUSED_PROVIDERS_KEY = "auth.unpausedProviders";
export interface PausedProviderSpec {
  /** The auth-rule provider id — the string stored in the array. */
  id: string;
  label: string;
  /** omp's own `disabled "<reason>"` text: the account risk un-pausing accepts. */
  risk: string;
}
export const PAUSED_PROVIDER_SPECS: readonly PausedProviderSpec[] = [
  {
    id: "google-antigravity",
    label: "Google Antigravity (Gemini, Claude, GPT-OSS)",
    risk:
      "Google's terms do not allow third-party sign-in and Google has suspended accounts that used it (see #18341). Use GEMINI_API_KEY (AI Studio) or google-vertex instead.",
  },
];
export const UNPAUSED_PROVIDERS_SETTING_GROUP: OmpSettingGroup = {
  title: "Unpaused providers",
  keys: [UNPAUSED_PROVIDERS_KEY],
};

/**
 * The per-agent judge-armed prewalk record (omp 18.22, issue #1206):
 * agent name → `"on"`, `"off"`, or a model pattern; `"on"` arms the
 * `prewalk.autoTarget` hand-off and the native judge decides per assignment
 * when nothing arms unconditionally (`task.agentPrewalk` beats it).
 * Allowlisted but NOT in OMP_SETTING_GROUPS: a record renders as a read-only
 * JSON span there (rows.tsx) and is REPLACE-not-merge, so
 * AgentPrewalkAutoSection owns the editable rows with the whole-record
 * spread discipline (ADR-0031).
 */
export const AGENT_PREWALK_AUTO_KEY = "task.agentPrewalkAuto";
export const AGENT_PREWALK_AUTO_SETTING_GROUP: OmpSettingGroup = {
  title: "Judge-armed subagent prewalk",
  keys: [AGENT_PREWALK_AUTO_KEY],
};

/**
 * Composer next-message predictions. `composer.predictions` is the master
 * (omp 18.9.0): after a completed turn omp asks the active model to predict
 * the user's next message and ghosts it in the empty composer.
 * `composer.predictionAlternatives` (omp 18.16.0, issue #1030) asks for up to
 * four distinct candidates instead of one. Allowlisted but NOT in
 * OMP_SETTING_GROUPS: upstream lists the alternatives key only while the
 * master reads true (omp `modes/settings.ts`, condition
 * `composerPredictionsEnabled`), and the generic group loop would show both
 * rows unconditionally; ComposerPredictionSection mirrors the listing rule.
 * Both are plain booleans whose Switch renders through SettingControl. Since
 * issue #1239 they are also the gate for THIS UI: the composer-predictions
 * bridge (composer-predictions-extension.ts) reads omp's effective value at
 * request time, so an off value here never bills a native-tab prediction.
 * The alternatives' pick-list UI is still open (issue #1030): the native
 * composer renders only the first choice. RPC `predict_word` answers a single
 * `suffix` and `predict_word_feedback` carries no rank — that is the daemon's
 * word completion, a different upstream feature this bridge never touches.
 */
export const COMPOSER_PREDICTIONS_KEY = "composer.predictions";
export const COMPOSER_PREDICTION_ALTERNATIVES_KEY = "composer.predictionAlternatives";
/**
 * How long one composer prediction may take before it is abandoned (omp
 * 19.4.10, issue #1666, upstream #22337): milliseconds, default 15000; raise
 * it on slow providers where predictions regularly time out. Listed by the
 * ComposerPrediction section only while the master reads true, upstream's own
 * `composerPredictionsEnabled` listing rule.
 */
export const COMPOSER_PREDICTION_TIMEOUT_MS_KEY = "composer.predictionTimeoutMs";
export const COMPOSER_PREDICTION_SETTING_GROUP: OmpSettingGroup = {
  title: "Composer predictions",
  keys: [COMPOSER_PREDICTIONS_KEY, COMPOSER_PREDICTION_ALTERNATIVES_KEY, COMPOSER_PREDICTION_TIMEOUT_MS_KEY],
};

/**
 * Step captions (omp 19.4.11, issue #1689, upstream #17456): when on, omp's
 * `tiny` model role writes a one-line plain-English caption for each
 * tool-calling step (from the step's text, tool calls, and results — never
 * the user's request or the thinking), shown above that step's usage row in
 * both native transcript tabs (via omp-ui's step-summaries bridge) and omp's
 * interactive TUI / CLI sessions. Each caption is a billed `tiny`-role
 * request that may hit another provider unless `models.offline` is on.
 * Allowlisted and owned by `StepSummariesSection` on Appearance → Display.
 */
export const DISPLAY_STEP_SUMMARIES_KEY = "display.stepSummaries";
/** The gate upstream puts on the step-summaries row (its `tokenUsageShown`
 *  condition): captions ride on the per-turn usage row this key shows. */
export const DISPLAY_SHOW_TOKEN_USAGE_KEY = "display.showTokenUsage";
export const DISPLAY_STEP_SUMMARIES_SETTING_GROUP: OmpSettingGroup = {
  title: "Step summaries",
  keys: [DISPLAY_STEP_SUMMARIES_KEY],
};

/**
 * omp 19.6.0 usage lines (issue #1749): replaces `display.showTokenUsage` with
 * a boolean master toggle (`display.usage.enabled`) and a 12-item enum array
 * (`display.usage.items`, 3 turn-footer items + 9 per-request items). Allowlisted
 * here and owned by `UsageDisplaySection` on Appearance → Display — NOT in
 * OMP_SETTING_GROUPS because `SettingControl` renders array keys as read-only JSON.
 */
export const DISPLAY_USAGE_ENABLED_KEY = "display.usage.enabled";
export const DISPLAY_USAGE_ITEMS_KEY = "display.usage.items";
export const DISPLAY_USAGE_ITEMS = [
  "turn.time",
  "turn.tokens",
  "turn.cost",
  "request.stamp",
  "request.delta",
  "request.duration",
  "request.input",
  "request.output",
  "request.cache",
  "request.ttft",
  "request.rate",
  "request.cost",
] as const;
export type DisplayUsageItem = (typeof DISPLAY_USAGE_ITEMS)[number];
export const DEFAULT_DISPLAY_USAGE_ITEMS: readonly DisplayUsageItem[] = [
  "turn.time",
  "turn.tokens",
  "turn.cost",
];
export const DISPLAY_USAGE_SETTING_GROUP: OmpSettingGroup = {
  title: "Usage lines",
  keys: [DISPLAY_USAGE_ENABLED_KEY, DISPLAY_USAGE_ITEMS_KEY],
};

/**
 * Credential-at-rest encryption (omp 19.4.1, issue #1511). Allowlisted but
 * NOT in OMP_SETTING_GROUPS: the security surface owns the row and its
 * rotate/reset warnings; the generic loop would show a bare boolean beside it.
 */
export const AUTH_ENCRYPT_KEY = "auth.encrypt";
export const AUTH_ENCRYPT_SETTING_GROUP: OmpSettingGroup = {
  title: "Credential encryption",
  keys: [AUTH_ENCRYPT_KEY],
};

/**
 * Tool-call interception (omp 19.4.1, issue #1511). Allowlisted but NOT in
 * OMP_SETTING_GROUPS: `toolInterceptor.rules` is an object array, which the
 * generic loop renders as a read-only JSON span (rows.tsx); a dedicated
 * section owns the editable rows.
 */
/**
 * The omp 19.4.3 MCP server rosters (issue #1576, upstream #19573 / #16783).
 * `mcp.allowedServers` scopes a session to the on-disk servers it names — the
 * config-backed twin of `--only-mcp`; empty loads every discovered server.
 * `mcp.acpServers` names on-disk servers an `omp acp` session loads alongside
 * the host's `session/new.mcpServers` list (a host entry of the same name
 * wins). Allowlisted but NOT in OMP_SETTING_GROUPS: string arrays render as a
 * read-only JSON span in the generic row (rows.tsx), so the page's "MCP
 * server rosters" section (StringListSettingSection, one instance per key)
 * owns the editable rows — whole-array replace, like every other array writer.
 */
export const MCP_ALLOWED_SERVERS_KEY = "mcp.allowedServers";
export const MCP_ACP_SERVERS_KEY = "mcp.acpServers";
export const MCP_SERVER_ROSTER_SETTING_GROUP: OmpSettingGroup = {
  title: "MCP server rosters",
  keys: [MCP_ALLOWED_SERVERS_KEY, MCP_ACP_SERVERS_KEY],
};

/**
 * The omp 19.4.3 eval-kernel env passthrough rosters (issue #1576, upstream
 * #14960): extra environment variable names (and name prefixes) Python eval
 * kernels inherit; provider API keys stay blocked by omp regardless. Same
 * array-editor reason as the MCP rosters — StringListSettingSection owns both
 * rows, and the effective values apply from the next kernel start.
 */
export const EVAL_ENV_PASSTHROUGH_NAMES_KEY = "eval.envPassthrough.names";
export const EVAL_ENV_PASSTHROUGH_PREFIXES_KEY = "eval.envPassthrough.prefixes";
export const EVAL_ENV_PASSTHROUGH_SETTING_GROUP: OmpSettingGroup = {
  title: "Eval env passthrough",
  keys: [EVAL_ENV_PASSTHROUGH_NAMES_KEY, EVAL_ENV_PASSTHROUGH_PREFIXES_KEY],
};

/**
 * The omp 19.4.3 per-model subagent effort ceilings (issue #1576, upstream
 * #16728): model-selector substring → effort ceiling (`{ "haiku": "medium" }`),
 * lowering `task.maxEffort` wherever the matching model is used, retry
 * fallbacks included; the longest matching key wins. Allowlisted but NOT in
 * OMP_SETTING_GROUPS: a record renders as a read-only JSON span there and is
 * REPLACE-not-merge (ADR-0031), so EffortCeilingsSection owns the editable
 * rows with whole-record spread writes.
 */
export const TASK_MAX_EFFORT_BY_MODEL_KEY = "task.maxEffortByModel";
export const TASK_EFFORT_CEILINGS_SETTING_GROUP: OmpSettingGroup = {
  title: "Subagent effort ceilings",
  keys: [TASK_MAX_EFFORT_BY_MODEL_KEY],
};

/**
 * The omp 19.8.12 per-model text tool call allowlist (issue #1899):
 * `tools.textToolCallModels`, a global/overlay/runtime-authority-only record
 * of `provider/model-id` → boolean allow/refuse overriding `tools.textToolCalls`
 * (project settings cannot enable it). Allowlisted but NOT in
 * OMP_SETTING_GROUPS: a record renders as a read-only JSON span there and is
 * REPLACE-not-merge (ADR-0031), so TextToolCallModelsSection owns the editable
 * rows with whole-record spread writes from `globalValue`.
 */
export const TOOL_TEXT_TOOL_CALL_MODELS_KEY = "tools.textToolCallModels";
export const TEXT_TOOL_CALL_MODELS_SETTING_GROUP: OmpSettingGroup = {
  title: "Text tool call models",
  keys: [TOOL_TEXT_TOOL_CALL_MODELS_KEY],
};

/**
 * The omp 19.4.8 continue shortcuts (issue #1616, upstream #22034): which of
 * the `.` and `c` submitted texts resume the agent instead of sending a
 * message (`[".", "c"]` by default; `[]` sends both as normal messages).
 * Allowlisted but NOT in OMP_SETTING_GROUPS: a string array renders as a
 * read-only JSON span there (rows.tsx), so ContinueShortcutsSection owns the
 * editable rows as two checkboxes with whole-array replace writes (the same
 * discipline as the 19.4.3 rosters). Upstream restricts the members to `.` and
 * `c` (config validation rejects anything else); an older binary publishes no
 * key, so the per-key skip rule hides the section.
 */
export const INPUT_CONTINUE_SHORTCUTS_KEY = "input.continueShortcuts";
export const INPUT_CONTINUE_SHORTCUTS_SETTING_GROUP: OmpSettingGroup = {
  title: "Continue shortcuts",
  keys: [INPUT_CONTINUE_SHORTCUTS_KEY],
};

/**
 * The omp 19.4.9 per-agent MCP access record (issue #1622, upstream #8599):
 * agent name → which MCP servers that agent's sessions see (`"*"` / `true` =
 * every server the parent has, `"none"` / `false` = none, or a list of server
 * names), replacing the agent definition's `mcp:` frontmatter without
 * unpacking it; agents without an entry keep their frontmatter. Allowlisted
 * but NOT in OMP_SETTING_GROUPS: a record renders as a read-only JSON span
 * there (rows.tsx) and is REPLACE-not-merge, so AgentMcpSection owns the
 * editable rows with the whole-record spread discipline (ADR-0031) — like
 * task.agentPrewalkAuto above. An older binary publishes no key, hiding the
 * section.
 */
export const TASK_AGENT_MCP_KEY = "task.agentMcp";
export const TASK_AGENT_MCP_SETTING_GROUP: OmpSettingGroup = {
  title: "Per-agent MCP access",
  keys: [TASK_AGENT_MCP_KEY],
};

/**
 * The omp 19.4.10 per-agent prompt-cache retention record (issue #1666,
 * upstream #22154): exact spawned-agent name → `providers.cacheRetention`
 * tier (`auto` / `short` / `long` / `none`), so `reviewer: short` keeps that
 * agent on 5-minute cache entries while the parent stays on `auto`. The entry
 * covers the agent's cache warming and survives a cold revive, and is not
 * inherited — the agent's own children resolve against the root session's
 * value. Allowlisted but NOT in OMP_SETTING_GROUPS: a record renders as a
 * read-only JSON span there (rows.tsx) and is REPLACE-not-merge, so
 * AgentCacheRetentionSection owns the editable rows with the whole-record
 * spread discipline (ADR-0031) — like task.agentMcp above. An older binary
 * publishes no key, hiding the section.
 */
export const TASK_AGENT_CACHE_RETENTION_KEY = "task.agentCacheRetentionOverrides";
export const TASK_AGENT_CACHE_RETENTION_SETTING_GROUP: OmpSettingGroup = {
  title: "Per-agent cache retention",
  keys: [TASK_AGENT_CACHE_RETENTION_KEY],
};

/**
 * The omp 19.8.13 per-agent Spotlight overrides record (issue #1904, upstream
 * #24102): exact spawned-agent name → `true` / `false` (`null` clears a lower
 * layer). Allowlisted but NOT in OMP_SETTING_GROUPS: a record renders as a
 * read-only JSON span there (rows.tsx) and is REPLACE-not-merge, so
 * AgentSpotlightSection owns the editable rows with the whole-record spread
 * discipline (ADR-0031). An older binary publishes no key, hiding the section.
 */
export const TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY = "task.agentSpotlightOverrides";
export const TASK_AGENT_SPOTLIGHT_OVERRIDES_SETTING_GROUP: OmpSettingGroup = {
  title: "Per-agent Spotlight",
  keys: [TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY],
};

/**
 * The omp 19.4.10 Hindsight conversation tags (issue #1666, upstream #22282):
 * labels synced onto Hindsight conversations; they change neither manual
 * memory writes nor recall. Allowlisted but NOT in MEMORY_SETTING_GROUPS: a
 * string array renders as a read-only JSON span in the generic row
 * (rows.tsx), so the Memory page's section (StringListSettingSection) owns
 * the editable rows — whole-array replace, like every other array writer.
 */
export const HINDSIGHT_CONVERSATION_TAGS_KEY = "hindsight.conversationTags";
export const HINDSIGHT_CONVERSATION_TAGS_SETTING_GROUP: OmpSettingGroup = {
  title: "Hindsight conversation tags",
  keys: [HINDSIGHT_CONVERSATION_TAGS_KEY],
};

export const TOOL_INTERCEPTOR_ENABLED_KEY = "toolInterceptor.enabled";
export const TOOL_INTERCEPTOR_RULES_KEY = "toolInterceptor.rules";
export const TOOL_INTERCEPTOR_SETTING_GROUP: OmpSettingGroup = {
  title: "Tool interceptor",
  keys: [TOOL_INTERCEPTOR_ENABLED_KEY, TOOL_INTERCEPTOR_RULES_KEY],
};

/** The omp settings the settings surface exposes, grouped for the omp page. */
export const OMP_SETTING_GROUPS: ReadonlyArray<OmpSettingGroup> = [
  {
    title: "Advisor",
    keys: [
      "advisor.enabled",
      "advisor.subagents",
      "advisor.syncBacklog",
      "advisor.immuneTurns",
      "advisor.reviewInterval",
      "advisor.maxNotesPerUpdate",
      // omp 18.12.1 (issue #882): minimum severity of a post-answer note that
      // wakes the agent; lower severities stay parked as a transcript card.
      "advisor.continueSeverity",
    ],
  },
  {
    title: "Context",
    keys: [
      "compaction.enabled",
      "compaction.idleEnabled",
      "autoResume",
      // omp 19.7.0 (issue #1765): boolean, default false. Applies tool/MCP
      // enable/disable/connect changes immediately by rewriting the cached
      // prompt prefix; a prompt-cache break makes the next request pay full
      // input price. Off holds changes until the next refresh, compaction, or
      // /refresh; non-expiring prompt caches apply immediately either way.
      "context.applyToolChangesImmediately",
      "compaction.thresholdPercent",
      "compaction.thresholdTokens",
      "compaction.reserveTokens",
      // omp 19.3 (issue #1417): output token budget for regular compaction
      // summaries, replacing min(0.8 × reserve, 16384); turn-prefix and
      // remote summaries are unaffected. Plain number row.
      "compaction.summaryMaxTokens",
      // omp 19.8.16 (issue #1970): after each SnapCompact, reminds the model
      // it can grep and read earlier tool calls and output at
      // history://current/archive (default false). Plain boolean row; older
      // binaries: per-key skip rule.
      "compaction.snapcompactReminder",
      // omp 18.11 (issue #871): pre-walks the context before the first turn.
      "prewalk.enabled",
      // omp 19.2 (issue #1338): auto-prewalk vocabulary. prewalk.auto is an
      // enum off|suggest|on|escalate whose options ride in from `omp config
      // list` via parseEnumOptions, so `escalate` — plan a judge-confirmed
      // task on the prewalk.from model, then hand off — appears on 19.2
      // binaries and not on older ones; prewalk.autoTarget (string, default
      // @smol) picks the hand-off target and gains the "@initial" value,
      // returning to the model AND thinking level that began an escalated
      // task. OmpPage.tsx's row hints carry the interaction notes omp's own
      // copy cannot. Both absent on older binaries — the per-key skip rule.
      "prewalk.auto",
      "prewalk.autoTarget",
      // omp 19.4.2 (issue #1552, upstream #21432): how long `escalate` waits
      // for the judge before moving the task to the planning model (ms,
      // default 1000; positive safe integer). Plain number row.
      "prewalk.escalateTimeoutMs",
      // omp 18.14 (issue #972): the planning model /prewalk restart returns to
      // (default @default) and the model or role prewalk hands off to at the
      // first edit (default @smol). Plain strings: model selector or @role.
      "prewalk.from",
      "prewalk.into",
      // omp 19.8.3 (issue #1836): opt into larger model windows (default
      // false); /extended-context on|off|status does the same per session.
      // Plain boolean row; an older binary publishes no key, so the per-key
      // skip rule hides the row.
      "extendedContext",
      // omp 19.8.3 (issue #1836): gates native plan mode entry (default
      // true). Plain boolean row; older binaries: per-key skip rule.
      "plan.enabled",
    ],
  },
  SHARPSHOOTER_SETTING_GROUP,
  {
    title: "Providers",
    description:
      "OpenRouter’s nitro variant prioritizes throughput. Longer watchdog budgets tolerate quiet reasoning but delay recovery from a dead stream; 0 disables a watchdog. OpenAI live steering is off by default since omp 18.14: steers then wait for the next tool boundary.",
    keys: [
      "providers.openrouterVariant",
      "providers.streamFirstEventTimeoutSeconds",
      "providers.streamIdleTimeoutSeconds",
      // omp 18.14.0 (issue #971): off by default, so a steer typed while a GPT
      // response streams waits for the next tool boundary. On, omp delivers it
      // into the streaming response over the Codex WebSocket; a lane that
      // rejects it (unsupported_native_inflight_message) falls back to a turn.
      "providers.openaiLiveSteering",
      // omp 18.17.0 (issue #1063): enum low|medium|high whose default flipped
      // to low and now applies to Codex too; medium restores the answer length
      // sessions had before the flip. The options ride in from
      // `omp config list` via parseEnumOptions, so no option plumbing here.
      "textVerbosity",
      // omp 18.17.0 (issue #1068): off by default. On, catalog-supported
      // standard Responses models run over WebSockets with HTTP/SSE fallback.
      // Transport only — not openaiLiveSteering's mid-response steering above;
      // the distinction and the sessions-started-afterwards timing live in
      // OmpPage.tsx's row hint, because omp's own description cannot be
      // edited to carry them.
      "providers.openaiResponsesWebsockets",
      // omp 19.7.0 (issue #1765): boolean, default false. Streams Gemini 3+
      // tool-call arguments as generated on Vertex AI and Google AI Ultra;
      // long calls show progress instead of a silent stream, but long
      // streamed calls fail as malformed more often.
      "providers.geminiStreamToolArguments",
      // omp 19.4.1 (issue #1511): processing tier for Devin requests; enum
      // none|priority whose options ride in from `omp config list` via
      // parseEnumOptions. `priority` sends the model's fast lane where it
      // has one — the same switch as /fast on a Devin model.
      "tier.devin",
      // omp 19.8.10 (issue #1882): serving lane for Fireworks and Fireworks
      // Nexus requests; enum standard|priority (default standard).
      "providers.fireworksTier",
      // omp 19.4.2 (issue #1552): whether OpenAI API web search may fetch
      // live pages. Off sends `external_web_access: false`, so search reads
      // only OpenAI's cached index; healthcare models then search only their
      // clinical index. Plain boolean row.
      "providers.openaiExternalWebAccess",
      // omp 19.4.2 (issue #1552): secret chips for pasted credentials. Enum
      // auto|on|off (default auto) whose options ride in from `omp config
      // list` via parseEnumOptions: auto obfuscates pasted and @s: secrets,
      // on also scans configured and credential-shaped values, off disables
      // protection. Upstream files this under its Providers tab's Privacy
      // group; the generic row is enough here — PRIVACY_SETTING_GROUP's
      // dedicated Providers-page switch covers telemetry only.
      "secrets.enabled",
      // omp 19.4.3 (issue #1576): show the short progress notes a model writes
      // between tool calls instead of thinking summaries (Claude Fable 5,
      // Mythos 5.1+, Opus 5.5, Sonnet 5.5). Plain boolean row.
      "thinkingProgressUpdates",
      // omp 19.4.3 (issue #1576): keeps a Claude subscription session's 1-hour
      // prompt cache warm while active, renewing every 30 seconds where
      // Anthropic offers the beta (omp 19.5.0 flipped its default to on for
      // Claude subscriptions). A cost preference — the renewals bill — so
      // OmpPage.tsx's row hint carries the spend caveat. Plain boolean row.
      "providers.anthropic.cacheKeepalive",
      // omp 19.5.0 (issue #1719): when Claude refuses a request, dumps the
      // refused request and any partial reply streamed before the refusal to
      // ~/.omp/logs/http-400-requests/ (default false). Plain boolean row;
      // OmpPage.tsx's row hint carries the privacy caveat. An older binary
      // publishes no key, so the per-key skip rule hides it.
      "providers.anthropic.dumpRefusals",
      // omp 19.4.7 (issue #1613, upstream #21444): how Exa searches with an
      // API key. Enum lite|full (default lite) whose options ride in from
      // `omp config list` via parseEnumOptions: lite is Exa's low-latency
      // search returning query-relevant highlights as snippets; full restores
      // the pre-19.4.7 behavior — auto search with per-result summaries and a
      // synthesized answer, which Exa bills for each summary. A cost
      // preference, so OmpPage.tsx's row hint carries the billing caveat. An
      // older binary publishes no key, so the per-key skip rule hides it.
      "exa.searchMode",
      // omp 19.5.0 (issue #1719, upstream #21775): lets the model pick a
      // configured engine from the web search chain per web_search call
      // (default false). Reports failure instead of falling back to the rest
      // of the chain when the chosen engine fails. Plain boolean row; an older
      // binary publishes no key, so the per-key skip rule hides it.
      "providers.webSearchProviderChoice",
      // omp 19.4.5 (issue #1608, upstream #21208 / #20812): how often omp polls
      // provider usage endpoints for the status-line quota and account
      // ranking; enum 30s|1m|5m|off (default 5m) whose options ride in from
      // `omp config list` via parseEnumOptions. Upstream files it under its
      // Providers tab's Services group. `off` stops background polls entirely;
      // OmpPage.tsx's row hint carries where usage then comes from and the
      // auth-broker caveat. An older binary publishes no key, so the per-key
      // skip rule hides the row.
      "usage.refreshInterval",
      // omp 19.7.1 (issue #1815): boolean, default true. Daily sweep removes
      // idle Antigravity CLI conversations after 14 days; off keeps them
      // indefinitely.
      "providers.antigravity-cli.conversationSweep",
      // omp 19.8.3 (issue #1835): renamed from providers.stencilDeltaTunnel
      // (omp 19.8.0, issue #1821); existing values migrate. Boolean, default
      // true. Sends only changed session content over a WebSocket delta
      // tunnel after the first request to reduce upload size, falling back
      // to HTTP when disabled or declined; covers omp pass (stencil) and
      // transport: pi-native auth gateways. An older binary publishes the
      // retired key only, so the per-key skip rule hides the row there.
      "providers.deltaTunnel",
      // omp 19.8.12 (issue #1901, upstream #23405): opt-in extension provider
      // discovery for omp auth-broker and omp auth-gateway serve. Both are
      // booleans, default false. Older binaries publish neither key, so the
      // per-key skip rule hides the rows.
      "auth.broker.extensions",
      "auth.gateway.extensions",
    ],
  },
  {
    title: "Display",
    keys: [
      DISPLAY_SHOW_TOKEN_USAGE_KEY,
      "hideThinkingBlock",
      // omp 19.8.9 (issue #1876): show short live work titles instead of
      // thinking summaries on supported Claude models. Plain boolean row.
      "thinkingTitles",
      "git.enabled",
      "colorBlindMode",
      // omp 19.3 (issue #1417): replaces the retired display.hideToolActivity
      // enum detailed|concise|hidden; options ride in via parseEnumOptions.
      "display.toolActivity",
      // omp 19.3 (issue #1417): hide the URL printed after a named Markdown
      // link when the label is an OSC 8 hyperlink. Plain boolean row.
      "tui.showLinkUrl",
      // omp 19.3 (issue #1417): opt-in fullscreen TUI (enum inline|fullscreen,
      // options ride in via parseEnumOptions); applies live.
      "tui.screen",
      // omp 19.4 (issue #1481): draws dashed language-labeled code frames in
      // terminal TUI instead of triple-backtick fence rows. Plain boolean row.
      "tui.codeFrame",
      // omp 19.4.3 (issue #1576, upstream #20839): text put before omp's live
      // terminal title (e.g. a per-profile emoji); empty for none, and an
      // extension's own setTitle() title shows as is. Plain string row — "" is
      // the documented clear, so SettingControl's empty-draft no-op needs this
      // key in its sentinel list.
      "tui.titlePrefix",
      // omp 19.8.6 (issue #1853): seconds to wait before showing the stalled-reply
      // request status line (default 60). Plain number row; older binaries:
      // per-key skip rule.
      "display.requestStatusDelaySeconds",
    ],
  },
  {
    // omp 19.4.2 (issue #1552, upstream #21378 / #21465): the opt-in gate on
    // the exit chord for an empty editor. Enum off|double|confirm (default
    // off) whose options ride in from `omp config list` via
    // parseEnumOptions: off quits at once, double asks for a second Ctrl+D
    // within a short window, confirm shows a yes/no dialog whose default
    // keeps the session. A boolean-ish safety preference users should find
    // without hand-editing layers; an older binary publishes no key, so the
    // per-key skip rule hides the row.
    title: "Input",
    keys: [
      "input.confirmExit",
      // omp 19.4.3 (issue #1576, upstream #21547 / #21229): the Ctrl+C sibling
      // of confirmExit — enum off|double|confirm (default off) gating a clear
      // of a non-empty prompt, whose options ride in via parseEnumOptions; a
      // gated clear does not arm the double-Ctrl+C exit. confirmInterrupt is
      // the plain boolean gate making Esc ask before stopping a running
      // main-agent turn (the working row's stop control still stops at once).
      // Both are interactive-TUI-side like confirmExit; OmpPage.tsx's row
      // hints carry that scoping. Older binaries: per-key skip rule.
      "input.confirmClear",
      "input.confirmInterrupt",
      // omp 19.8.2 (issue #1827, #1828): enum steer|aside (default steer)
      // routing mid-run messages either directly to main or to a /btw side
      // turn that hands off an <inject> refocus when done.
      "steeringTarget",
      // omp 19.8.3 (issue #1836): /btw answers wrap a steering prompt in
      // <inject>…</inject> when on (default false); RPC btw follows it
      // when inject is omitted. Plain boolean row; older binaries: per-key
      // skip rule.
      "btw.inject",
      // omp 19.8.15 (issue #1928): in Tern, /btw and aside answers can open
      // new blocks, tabs, sessions, and files when asked (default true).
      // Plain boolean row; older binaries: per-key skip rule.
      "btw.ternActions",
      // omp 19.8.4 (issue #1843): line count above which pastes save straight
      // to a local:// file instead of opening the large-paste menu (default 2000;
      // 0 disables auto-filing). Plain number row; older binaries: per-key
      // skip rule.
      "paste.autoFileThreshold",
    ],
  },
  {
    // omp 19.2 (issue #1335): the Vim rework (upstream PR #20037) adds three
    // TUI input keys. tui.vimStartMode is an enum insert|normal (default
    // insert, the mode each prompt and Vim-mode dialog starts in), whose
    // options ride in from `omp config list` via parseEnumOptions like every
    // other enum row; tui.vimShowCommand (boolean, default true) echoes a
    // half-typed command in the status line; tui.vimYankToClipboard (boolean,
    // default false) makes every yank copy to the system clipboard — with the
    // rework, plain `y` no longer does unless this is on, which is exactly the
    // silent default flip these rows exist to soften. An older binary
    // publishes none of them, so the per-key skip rule hides the section.
    title: "Terminal (Vim)",
    keys: ["tui.vimStartMode", "tui.vimShowCommand", "tui.vimYankToClipboard"],
  },
  {
    // omp 18.17.0 (issue #1069): edit dialect, including none, which removes
    // only edit and force-enables bash even when bash.enabled is off.
    // Options ride in from `omp config list` via parseEnumOptions, so older
    // binaries keep their own option set. OmpPage.tsx's row hint carries the
    // safety, degraded diff receipts, and sessions-started-afterwards caveats.
    // omp 18.19–18.22 (issue #1206) adds the todo mid-run nudge policy (enum
    // off|capped|backoff), grep's per-match context lines (the defaults
    // dropped to 0 in 18.20.1, which is why the rows exist), the selective
    // commit gate behind /commit, the disassembler backend enum
    // (auto|ghidra|ida|none), and find's verification model override plus its
    // verified-passage hit threshold (both unset = omp's built-in behavior).
    // Each is a plain scalar row; keys an older binary does not publish
    // render no row, the existing per-key skip rule.
    // omp 19.1 (issue #1273): `edit.mode` gains the `magic` value — described
    // changes a fast model turns into patches — whose option rides in from
    // `omp config list` like the rest of the enum; `edit.magic.model` picks
    // the apply model (selector or @role alias, empty = the smol role) and
    // renders as a plain string row.
    // omp 19.1 (issue #1275): the disassembler enum gains `binja` (Binary
    // Ninja), whose option rides in via parseEnumOptions like the others, and
    // `binja.installDir` points at that install (empty = auto-detect).
    // omp 19.1.1 (issue #1292): todo.backend names the extension-registered
    // todo backend the session's list mirrors to (string; `native` — the
    // default — mirrors nothing), and computer.takeover (enum, default
    // fallback) decides when a computer-tool call reruns in foreground
    // takeover; its options ride in from `omp config list` via
    // parseEnumOptions like every other enum row here.
    title: "Tools",
    keys: [
      "edit.mode",
      EDIT_MAGIC_MODEL_KEY,
      // omp 19.8.2 (issue #1827): boolean, default true. Recovers inline edits
      // emitted in text by models using text tool calls; follows
      // tools.textToolCalls and the per-model allowlist below.
      "edit.recoverInlineEdits",
      // omp 19.8.2 (issue #1827), flipped in omp 19.8.12 (issue #1899):
      // boolean, default false. Off reports every text-based tool call as
      // failed without running it; per-model overrides in
      // tools.textToolCallModels win when present, and both keys are
      // global/overlay/runtime authority only (no project layer).
      "tools.textToolCalls",
      "todo.midRunNudges",
      "todo.backend",
      "grep.contextBefore",
      "grep.contextAfter",
      "commit.enabled",
      "disassembler.backend",
      BINJA_INSTALL_DIR_KEY,
      "computer.takeover",
      // omp 19.7.0 (issue #1765): boolean, default true. Shows a separate
      // animated agent cursor on macOS, Windows, and composited X11 (not
      // Wayland); never moves the user's pointer and is excluded from
      // screenshots; applies to the next desktop session.
      "computer.agentCursor",
      // omp 19.8.7 (issue #1869): enum raster|umbra choosing the light vs dark
      // agent cursor for desktop computer use and the Chrome relay.
      "tools.agentCursorStyle",
      "find.verifyModel",
      "find.hitThreshold",
      // omp 19.3 (issue #1417): per-call deadline of one find invocation in
      // ms (1000–600000, default 20000); expiry returns the hits verified so
      // far. Plain number row.
      "find.timeoutMs",
      // omp 19.3 (issue #1417): how long wait blocks on the agent's own
      // background jobs with nothing new — `ladder` (default), a duration
      // such as `90s`, or `none` (only a finished job, message, or interrupt
      // ends it). Enum-style options ride in via parseEnumOptions.
      "wait.idleTimeout",
      // omp 19.6.1 (issue #1753): boolean opt-in that interrupts long main-agent
      // waits when a background job or subagent goes quiet, no update reaches the
      // user, or finished results are waiting to be processed. Plain Switch row;
      // binaries that do not publish the key omit it via the per-key skip rule.
      "wait.watchdog",
      // omp 19.4 (issue #1481): enables judge-driven tab.act/tab.expect and
      // win.act/win.expect (enum auto|on|off, default auto). Options ride in
      // via parseEnumOptions.
      "act.enabled",
      // omp 19.4.3 (issue #1576, upstream #21419): which keys answer an
      // approval prompt in the interactive TUI. Enum default|strict whose
      // options ride in from `omp config list` via parseEnumOptions: strict
      // ignores Enter and leaves arrows to the editor, so approve is a click
      // or Ctrl+Enter and deny is Esc. The gesture constraint is TUI-side
      // only — omp-ui answers rpc-ui approvals through its own select-card
      // protocol (packages/core/src/approval.ts), which this key never
      // touches; OmpPage.tsx's row hint carries that scoping.
      "tools.approvalKeys",
      // omp 19.4.1 (issue #1511): the gitlab tool's enable gate (boolean,
      // default false). Plain Switch row; an older binary publishes no key,
      // so the per-key skip rule hides it.
      "gitlab.enabled",
      // omp 19.4.1 (issue #1511): share one OpenSSH ControlMaster connection
      // per host for ssh:// reads, writes and probes (boolean, default true);
      // off passes no ControlMaster options so ssh_config applies unmodified.
      "ssh.multiplexing",
      // omp 19.4.10 (issue #1666, upstream #22311): which browser
      // `omp browser-relay install` registers the browse extension in and
      // `omp browser-relay chill` restarts (enum auto|chrome|chrome-beta|
      // chrome-dev|chrome-canary|chromium|brave|helium, default auto). Enum
      // options ride in from `omp config list` via parseEnumOptions. OmpPage.
      // tsx's row hint carries that this names the browser-relay CLI's
      // target, not omp-ui's embedded browser pane. An older binary publishes
      // no key; the per-key skip rule hides the row.
      "browser.relayBrowser",
      // omp 19.8.3 (issue #1836): Spotlight experiment gate (default false).
      // On, Spotlight shaping, find ranking, spotlight compaction and
      // omp spot run; a Stencil sign-in alone no longer enables them.
      // Plain boolean row; older binaries: per-key skip rule.
      "spotlight.experiment.enabled",
      // omp 19.8.13 (issue #1904, upstream #24102): keep judge-based `find`
      // ranking while Spotlight still shapes tool output. Boolean, default
      // true; PI_SPOTLIGHT_FIND overrides it. Per-key skip rule on older omp.
      "spotlight.experiment.find",
      // omp 19.8.3 (issue #1836): artifact spill/tail inline windows for
      // bash/eval output (KB, KB, lines; defaults 50 / 20 / 500). Plain
      // number rows; older binaries: per-key skip rule.
      "tools.artifactSpillThreshold",
      "tools.artifactTailBytes",
      "tools.artifactTailLines",
    ],
  },
  {
    // omp 19.1 (issue #1275): MCP servers moved into the omp daemon. On
    // (default), every omp instance shares one process per server with a
    // cached tool catalog; off keeps private per-session servers. Shared
    // servers stop after mcp.idleStopMinutes of disuse (default 5) and
    // restart on the next request. A boolean row and a number row; an older
    // binary publishes neither, so the per-key skip rule hides both.
    title: "MCP daemon",
    keys: ["mcp.shared", "mcp.idleStopMinutes", "mcp.namespaceThreshold"],
  },
  {
    // Python for the eval tool (#671). An omp that publishes neither key
    // renders no section — readOmpSettings' per-key rule already covers it.
    // omp 19.2 (issue #1335) adds eval.tools.enabled: eval cells define tools
    // (@tool in Python, tool(fn) in JS) subagents can call only when this is
    // on — a default flip to false shipped with 19.2, so agents that relied
    // on eval-defined tools lose them silently without this row. A plain
    // boolean Switch row.
    // omp 19.4.3 (issue #1576, upstream #16699): eval.workpool.freshAgents
    // (boolean, default false) spawns a fresh workpool agent for every item
    // instead of reusing idle workers — the default a workpool() call gets
    // when it passes no freshAgents override of its own. Plain Switch row.
    title: "Python",
    keys: [
      PYTHON_INTERPRETER_KEY,
      "python.kernelMode",
      "eval.tools.enabled",
      "eval.workpool.freshAgents",
    ],
  },
  {
    // Per-call LSP request/diagnostic timeout. `lsp.requestTimeout` is an
    // omp 18.11.2 key; an older binary that doesn't publish it renders no
    // section — readOmpSettings' per-key rule already covers it (issue #871).
    // omp 19.4.3 (issue #1576, upstream #18204): the project-trust gates —
    // whether a repository may supply LSP config, server binaries, or
    // workspace-diagnostic checkers that execute project-controlled code.
    // Upstream reads these from user layers only (a project cannot turn its
    // own checkers on); `omp config set` writes the global layer anyway, so
    // the generic row is the right editor. Plain boolean Switch rows.
    title: "Language server",
    description:
      "Per-call timeout for language-server requests and diagnostics.",
    keys: [
      "lsp.requestTimeout",
      "lsp.projectConfig",
      "lsp.localBinaries",
      "lsp.workspaceDiagnostics",
    ],
  },
  {
    // omp 18.12.3 (issue #954): the `widget` model role designs one live widget
    // per running background job, which the Jobs pane and HUD jobs chip draw.
    // Off stops omp from authoring widgets, so no further widget model calls.
    // omp 19.1 (issue #1275) adds pty.notify: enum on|off (default on) for the
    // "an interactive console is waiting on keyboard input" notices a bash pty
    // job raises; off silences them. Options ride in via parseEnumOptions.
    // omp 19.4.3 (issue #1576, upstream #21015): launch.ownerNotifications
    // (boolean, default true) delivers a bash service's exit and notify events
    // to the session that started or adopted it. Off, services register
    // without an owner: they stay listed in proc:// with status and logs, but
    // no session is notified and wait does not wait on them (a service
    // started with an explicit notify regex keeps its owner either way).
    // omp-ui surfaces those events (async-notify.ts / async-notices.ts), so a
    // user muting them needs the row. Plain boolean Switch row.
    title: "Background jobs",
    keys: ["async.widgets", "pty.notify", "launch.ownerNotifications"],
  },
  {
    // omp 18.14 (issue #975): off by default. On, a task call may name each
    // item's assignment by `taskFile` (absolute path or local:// URL, ≤4 MiB)
    // instead of inline `task`; omp records the file's SHA-256 on the result.
    // omp 18.17.0 (issue #1067) adds `task.workerThreads`: it caps the worker
    // THREADS subagents fan out onto, not concurrent subagents, and 0 keeps
    // every subagent on the main thread — semantics OmpPage.tsx's row hint
    // carries verbatim, because omp's own description cannot be edited.
    title: "Subagents",
    keys: [
      "task.file",
      "task.workerThreads",
      // omp 18.20+ (issue #1206): enum off|suggest|on — the native judge
      // (resolved through the `judge` role) splits each new top-level prompt
      // into concurrent parts; suggest only reports the split, on tells the
      // agent to delegate it. Needs a native judge and the task tool;
      // without them nothing is judged. Plain enum row; options ride in via
      // parseEnumOptions.
      "task.autoParallel",
      // omp 19.2 (issue #1335): task.crossInstance (boolean, default true)
      // lets other omp instances in the same folder read agent outputs and
      // send messages that can wake agents. The enabled-by-default shipped
      // with 19.2, so fleet users who want isolation get this row instead of
      // a hand-edited config.yaml. A plain boolean Switch row.
      "task.crossInstance",
      // omp 19.4 (issue #1481): default flipped from 2 to 1 — prevents
      // subagents from spawning nested subagents unless raised to 2+ or -1
      // (unlimited); 0 disables subagents. Plain number row.
      "task.maxRecursionDepth",
      // omp 19.4.9 (issue #1622, upstream #8599 pair): what a subagent that
      // finishes with background bash jobs still running does. Enum
      // handoff|block (default handoff) whose options ride in from `omp config
      // list` via parseEnumOptions: handoff returns the result at once and
      // passes its running bash jobs to the parent; block refuses every turn
      // end while any job runs. OmpPage.tsx's row hint carries which jobs are
      // unaffected by handoff. An older binary publishes no key, so the
      // per-key skip rule hides the row.
      "task.pendingJobs",
      // omp 19.4.3 (issue #1576, upstream #20963): off, subagents get no peer
      // roster and their `write agent://` sends fail — results still reach the
      // parent and the main agent can still message its subagents. Plain
      // boolean Switch row.
      "task.peerMessaging",
      // omp 19.4.10 (issue #1666, release notes): how many finished subagents
      // stay live in memory at once (default 16); beyond the cap the ones idle
      // longest are parked to disk right away and revived automatically when
      // messaged or resumed. 0 removes the limit. Plain number row; an older
      // binary publishes no key, so the per-key skip rule hides it.
      "task.maxIdleAgents",
      // omp 19.8.6 (issue #1853): when on (default off), subagents started
      // together on OpenAI GPT-5.6+ share a prompt cache write. Plain boolean
      // row; older binaries: per-key skip rule.
      "task.promptCacheFanout",
      // omp 19.8.7 (issue #1869): boolean, default true. Caps subagent
      // reasoning effort at the parent session's level (^model:level tags stay uncapped).
      "task.capEffortAtParent",
    ],
  },
  GIT_SETTING_GROUP,
  {
    // omp 19.3 (issue #1417): notices and notifications omp turned off by
    // default. tools.commandNotices restores the tool-mount notice the
    // 19.3 tool-commands rename silenced; startup.modelScopeNotice lists the
    // models Ctrl+P cycles through when --models scopes them; completion.notify
    // (enum on|off, default on) covers turn-finish and plan-ready pings.
    // Plain rows; enum options ride in via parseEnumOptions.
    title: "Notices",
    keys: ["tools.commandNotices", "startup.modelScopeNotice", "completion.notify"],
  },
  {
    // omp 19.3 (issue #1417) misc additions. images.questionRouting (enum
    // auto|active) keeps image questions on the active model; options ride in
    // via parseEnumOptions. codexResets.expirySalvage (default true) spends
    // expiring Codex resets early; off is exhaustion-only policy and forfeits
    // remaining headroom. git.childRepoDiscovery (default true) adopts a lone
    // direct-child checkout when cwd is outside any repository.
    title: "Misc",
    keys: [
      "images.questionRouting",
      // omp 19.7.0 (issue #1765): number, default 25. Percent of the provider
      // image limit dropped at once when a conversation exceeds it; larger
      // steps rewrite the cached prompt less often, while 0 drops exactly the
      // excess and breaks the prompt cache with every new image past the
      // limit. Generic raw number row; no custom enum or clamp.
      "images.evictionStep",
      "codexResets.expirySalvage",
      "git.childRepoDiscovery",
    ],
  },
];
/** omp 19.8.7 (issue #1869): enum global|project|session controlling where
 *  in-session /models edits write role changes. Rendered inside ModelRolesSection. */
export const OMP_MODEL_ROLE_STORAGE_KEY = "modelRoleStorage";
export const OMP_SETTING_KEYS: readonly string[] = [
  ...OMP_SETTING_GROUPS.flatMap((group) => group.keys),
  ...MEMORY_SETTING_GROUP.keys,
  ...WEB_SEARCH_SETTING_GROUP.keys,
  ...PRIVACY_SETTING_GROUP.keys,
  ...SHARE_SETTING_GROUP.keys,
  ...APPROVAL_SETTING_GROUP.keys,
  ...TOOL_APPROVAL_POLICIES_SETTING_GROUP.keys,
  ...SPEND_CAP_SETTING_GROUP.keys,
  ...RESTRICTED_FOLDERS_SETTING_GROUP.keys,
  ...LIVE_VOICE_SETTING_GROUP.keys,
  ...STATUS_LINE_SETTING_GROUP.keys,
  ...COMPACTION_MODEL_THRESHOLD_SETTING_GROUP.keys,
  ...CONTEXT_FILES_SETTING_GROUP.keys,
  ...COMPOSER_PREDICTION_SETTING_GROUP.keys,
  // omp 19.4.11 (issue #1689): the step-summaries switch — a dedicated gated
  // section (StepSummariesSection), so it rides the write boundary here
  // rather than through OMP_SETTING_GROUPS.
  ...DISPLAY_STEP_SUMMARIES_SETTING_GROUP.keys,
  // omp 19.6.0 (issue #1749): usage lines master toggle and 12-item array —
  // dedicated section (UsageDisplaySection), so they ride the write boundary
  // here rather than through OMP_SETTING_GROUPS.
  ...DISPLAY_USAGE_SETTING_GROUP.keys,
  ...UNPAUSED_PROVIDERS_SETTING_GROUP.keys,
  ...AGENT_PREWALK_AUTO_SETTING_GROUP.keys,
  ...AUTH_ENCRYPT_SETTING_GROUP.keys,
  ...TOOL_INTERCEPTOR_SETTING_GROUP.keys,
  // omp 19.4.3 (issue #1576): the two array rosters and the effort-ceiling
  // record — dedicated sections, so they ride the write boundary here rather
  // than through OMP_SETTING_GROUPS.
  ...MCP_SERVER_ROSTER_SETTING_GROUP.keys,
  ...EVAL_ENV_PASSTHROUGH_SETTING_GROUP.keys,
  ...TASK_EFFORT_CEILINGS_SETTING_GROUP.keys,
  ...TEXT_TOOL_CALL_MODELS_SETTING_GROUP.keys,
  // omp 19.4.8 (issue #1616): the continue-shortcut roster — a dedicated
  // section, so it rides the write boundary here rather than through
  // OMP_SETTING_GROUPS.
  ...INPUT_CONTINUE_SHORTCUTS_SETTING_GROUP.keys,
  // omp 19.4.9 (issue #1622): the per-agent MCP access record — a dedicated
  // section, so it rides the write boundary here rather than through
  // OMP_SETTING_GROUPS.
  ...TASK_AGENT_MCP_SETTING_GROUP.keys,
  // omp 19.4.10 (issue #1666): the per-agent cache-retention record (a
  // dedicated section) and the Hindsight conversation-tag list (the Memory
  // page's StringListSettingSection) — both ride the write boundary here
  // rather than through OMP_SETTING_GROUPS.
  ...TASK_AGENT_CACHE_RETENTION_SETTING_GROUP.keys,
  ...TASK_AGENT_SPOTLIGHT_OVERRIDES_SETTING_GROUP.keys,
  ...HINDSIGHT_CONVERSATION_TAGS_SETTING_GROUP.keys,
  OMP_MODEL_ROLE_STORAGE_KEY,
];
/** modelRoles is a record edited per-role, so it is handled apart from the scalar list. */
export const OMP_MODEL_ROLES_KEY = "modelRoles";
/** omp's built-in roles, in omp's own order (v17.2.7 config/model-roles.ts MODEL_ROLE_IDS).
 *  omp 18.2.x added a `web` role, deliberately NOT listed here: the Providers page owns it
 *  as a closed select (ADR-0036), because the omp page's free-text row would bypass the
 *  ADR-0027 list contract. omp 18.4.0 added a `judge` kind role, likewise NOT listed here:
 *  the generic row would offer the model[:level] thinking suffix, which judgment selectors
 *  never take — JudgeRoleRow renders it from its own catalog instead (issue #669).
 *  OmpPage.commitRole spreads the whole record, so these siblings round-trip untouched. */
export const OMP_MODEL_ROLE_IDS = [
  "default",
  "smol",
  "slow",
  "vision",
  "plan",
  "designer",
  "commit",
  "tiny",
  "task",
  "advisor",
] as const;

/** omp's model-kind role for structured judgment (omp 18.4.0, issue #669).
 *  NOT in OMP_MODEL_ROLE_IDS: the generic chat row would offer the
 *  model[:level] thinking suffix, which judgment selectors never take.
 *  JudgeRoleRow renders it; commitRole's merged-record spread keeps every
 *  sibling role in one write. */
export const OMP_JUDGE_ROLE_ID = "judge";

/** omp's model-kind role for cloud speech/TTS (omp 19.8.0, issue #1816).
 *  NOT in OMP_MODEL_ROLE_IDS: the generic chat row would offer the
 *  model[:level] thinking suffix, which TTS selectors never take.
 *  SpeechRoleRow renders it; commitRole's merged-record spread keeps every
 *  sibling role in one write. */
export const OMP_SPEECH_ROLE_ID = "speech";

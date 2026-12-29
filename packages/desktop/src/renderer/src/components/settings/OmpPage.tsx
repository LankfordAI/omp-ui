import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  OMP_MODEL_ROLE_STORAGE_KEY,
  OMP_MODEL_ROLES_KEY,
  OMP_SETTING_GROUPS,
} from "@omp-ui/core/omp-settings-keys";
import { findRecord, sessionCwd, useStore } from "../../store";
import { Button, Empty, Label } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";
import { OMP_MISSING, type FooterContext, type Load } from "./types";
import {
  AGENT_PREWALK_AUTO_KEY,
  APPROVAL_SETTING_KEY,
  AUTH_ENCRYPT_KEY,
  COMPOSER_PREDICTION_ALTERNATIVES_KEY,
  COMPOSER_PREDICTION_TIMEOUT_MS_KEY,
  COMPOSER_PREDICTIONS_KEY,
  DISPLAY_SHOW_TOKEN_USAGE_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
  CONTEXT_FILES_EXTRA_KEY,
  EVAL_ENV_PASSTHROUGH_NAMES_KEY,
  EVAL_ENV_PASSTHROUGH_PREFIXES_KEY,
  INPUT_CONTINUE_SHORTCUTS_KEY,
  LIVE_AUTO_GAIN_KEY,
  LIVE_ECHO_CANCELLATION_KEY,
  LIVE_IDLE_STOP_MINUTES_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_NOISE_SUPPRESSION_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  LIVE_MODEL_SETTING_KEY,
  LIVE_PROVIDER_SETTING_KEY,
  LIVE_SLEEP_PREVENTION_SETTING_KEY,
  LIVE_VOICE_SETTING_KEY,
  MCP_ACP_SERVERS_KEY,
  MCP_ALLOWED_SERVERS_KEY,
  OMP_MAX_CONCURRENCY_KEY,
  OMP_SUBAGENT_MODELS_KEY,
  SESSION_MAX_COST_KEY,
  SESSION_WARN_COST_KEY,
  SPEECH_SPEED_SETTING_KEY,
  SPEECH_CLOUD_SETTING_KEY,
  RESTRICTED_FOLDERS_KEY,
  TASK_MAX_EFFORT_BY_MODEL_KEY,
  TASK_AGENT_CACHE_RETENTION_KEY,
  TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
  TASK_AGENT_MCP_KEY,
  TTS_LOCAL_SPEED_SETTING_KEY,
  STATUS_LINE_SEGMENT_OPTIONS_KEY,
  TOOL_APPROVAL_POLICIES_KEY,
  TOOL_TEXT_TOOL_CALL_MODELS_KEY,
  TOOL_INTERCEPTOR_ENABLED_KEY,
  TOOL_INTERCEPTOR_RULES_KEY,
  UNPAUSED_PROVIDERS_KEY,
  EVAL_ENV_PASSTHROUGH_SETTING_GROUP,
  MCP_SERVER_ROSTER_SETTING_GROUP,
} from "@omp-ui/core/omp-settings-keys";
import { ModelRolesSection } from "./ModelRolesSection";
import { SubagentModelsSection } from "./SubagentModelsSection";
import { SubagentConcurrencySection } from "./SubagentConcurrencySection";
import { SpendCapSection } from "./SpendCapSection";
import { ApprovalModeSection } from "./ApprovalModeSection";
import { RestrictedFoldersSection } from "./RestrictedFoldersSection";
import { ComputerControlSection } from "./ComputerControlSection";
import { ContextFilesSection } from "./ContextFilesSection";
import { LiveVoiceSection } from "./LiveVoiceSection";
import { StatusLineSection } from "./StatusLineSection";
import { ComposerPredictionSection } from "./ComposerPredictionSection";
import { StepSummariesSection } from "./StepSummariesSection";
import { UsageDisplaySection } from "./UsageDisplaySection";
import { UnpausedProvidersSection } from "./UnpausedProvidersSection";
import { AgentPrewalkAutoSection } from "./AgentPrewalkAutoSection";
import { AuthEncryptSection } from "./AuthEncryptSection";
import { ToolInterceptorSection } from "./ToolInterceptorSection";
import { StringListSettingSection } from "./StringListSettingSection";
import { ContinueShortcutsSection } from "./ContinueShortcutsSection";
import { EffortCeilingsSection } from "./EffortCeilingsSection";
import { TextToolCallModelsSection } from "./TextToolCallModelsSection";
import { AgentMcpSection } from "./AgentMcpSection";
import { AgentCacheRetentionSection } from "./AgentCacheRetentionSection";
import { AgentSpotlightSection } from "./AgentSpotlightSection";

// Localized hints that replace omp's own description for rows whose copy the
// UI must state regardless of the installed binary's wording (#1063).
export const ROW_HINTS: Partial<Record<string, string>> = {
  textVerbosity: "How long omp's written answers run. omp 18.17 flipped the default to low, and it now applies to Codex too — shorter answers that finish sooner. medium restores the previous answer length. Changes apply to sessions started afterwards.",
  "task.workerThreads": "Caps the worker THREADS subagents run on (default 4), not how many subagents may run at once. Up to 8 concurrent subagents stay on the main thread; a worker joins at 9 and one more at each doubling (18, 36, 72). 0 keeps every subagent on the main thread — it does not mean unlimited. Changes apply to sessions started afterwards.",
  "edit.mode": "Selects the edit tool's dialect. magic takes described changes — Markdown bullets of what to change, per file — and a fast model writes and applies the patch; pick its model on the edit.magic.model row (empty = the smol role). none removes only the edit tool; bash stays available and is force-enabled even when bash.enabled is off. This is not a read-only or safety mode. With none, whole-file rewrites via write carry no structured diff, so change receipts and diff cards degrade; review depends on later repository diffs. Changes apply to sessions started afterwards.",
  // omp 19.2 (issue #1338): the escalate/@initial interaction — which row
  // means what for escalation — is spread over three keys and an upstream
  // doc; the per-row descriptions cannot carry it.
  "prewalk.auto":
    "Ask the native judge, per task, whether to prewalk. escalate (omp 19.2+) plans a judge-confirmed task on the prewalk.from model — memory recall, hooks and auto thinking all run there — then hands off from it; when prewalk.from already is the active model this behaves like on. Needs a native judge; without one nothing is classified. Changes apply to sessions started afterwards.",
  "prewalk.autoTarget":
    "Model or role the automatic hand-off goes to at the first edit/write (default @smol). @initial (omp 19.2+, escalate only) hands back to the model and thinking level the task started on; under on it warns once and hands off to @smol instead. Changes apply to sessions started afterwards.",
  // omp's own description cannot say this is transport, not live steering.
  "providers.openaiResponsesWebsockets":
    "Sends catalog-supported standard Responses traffic over WebSockets instead of HTTP/SSE, falling back to HTTP/SSE automatically when a connection fails. This is TRANSPORT only — it is not live steering, which stays on its own row. A model or request that sets it false is unaffected. Changes apply to sessions started afterwards.",
  "task.maxRecursionDepth":
    "Subagent generations allowed, counting from this session: 0 disables subagents, 1 (the omp 19.4 default, down from 2) lets this session spawn subagents without nesting, 2+ allows nested subagents, and -1 removes the limit. Changes apply to sessions started afterwards.",
  "tui.codeFrame":
    "Draws code blocks between dashed hairlines labeled with the language instead of literal fence rows. Affects PTY/terminal tabs and standalone CLI runs; native transcript tabs use their own code-block styling.",
  // omp 19.4.2 (issue #1552): the gate lives in omp's interactive TUI editor;
  // omp's own copy cannot say which surfaces this row actually affects.
  "input.confirmExit":
    "Gates the exit chord on an empty editor: double requires a second Ctrl+D within a short window, confirm shows a yes/no dialog whose default keeps the session, off quits at once (the default). Affects PTY/terminal tabs and standalone CLI runs — native transcript tabs run omp in RPC mode, which has no exit chord. Changes apply to sessions started afterwards.",
  // omp 19.4.3 (issue #1576): same interactive-TUI scoping as confirmExit —
  // omp's own copy cannot say native transcript tabs are unaffected.
  "input.confirmClear":
    "Gates clearing a non-empty prompt: double requires a second Ctrl+C within a short window, confirm shows a yes/no dialog, off clears at once (the default). A gated clear does not arm the double-Ctrl+C exit. Affects PTY/terminal tabs and standalone CLI runs — native transcript tabs run omp in RPC mode, where the composer is omp-ui's own. Changes apply to sessions started afterwards.",
  "input.confirmInterrupt":
    "Asks before Esc stops a running main-agent turn; only an explicit yes stops it. The working row's stop control stops at once either way. Affects PTY/terminal tabs and standalone CLI runs — native transcript tabs answer Esc through omp-ui's own interrupt control. Changes apply to sessions started afterwards.",
  // The key-gesture constraint is TUI-side: omp-ui answers rpc-ui approvals
  // through its own select card (packages/core/src/approval.ts), which this
  // key never touches — the fact omp's copy cannot mention.
  "tools.approvalKeys":
    "Which keys answer an approval prompt: strict ignores Enter and leaves the arrow keys to the editor, so approving is a click or Ctrl+Enter and denying is Esc; a habitual Enter can't approve, deny, or send a half-written draft. Affects approval dialogs in PTY/terminal tabs and standalone CLI runs — omp-ui's native transcript answers approvals through its own select card, unaffected by this key. Changes apply to sessions started afterwards.",
  // Cost preference: the renewals bill, and the beta is account-gated —
  // users toggling it on should read that here, not in release notes.
  "providers.anthropic.cacheKeepalive":
    "Renews a Claude subscription session's 1-hour prompt cache every 30 seconds while active, where Anthropic offers the beta for your account (omp 19.5.0 enables this by default for Claude subscriptions). The renewals bill as cache writes, so this trades spend for cache warmth; once renewed, the entry expires about 5 minutes after the last renewal rather than an hour after the last request. Changes apply to sessions started afterwards.",
  // omp 19.5.0 (issue #1719): refusal dumps persist private request/reply
  // content on disk, so the row hint states the dump path, retention, and
  // privacy caveat.
  "providers.anthropic.dumpRefusals":
    "When Claude refuses a request, saves the refused request and any partial reply streamed before the refusal to ~/.omp/logs/http-400-requests/ (kept 7 days, 64 MB total) with an event timeline, timing, and token counts; the error names the dump file. Privacy note: the dump can contain private request and reply content. Changes apply to sessions started afterwards.",
  // Cost preference (omp 19.4.7, issue #1613): Exa switched keyed setups to
  // lite by default, and omp's own one-line description cannot say full bills.
  "exa.searchMode":
    "How Exa searches with an API key: lite (the omp 19.4.7 default) is Exa's low-latency search returning query-relevant highlights as snippets; full restores the previous behavior — auto search with per-result summaries and a synthesized answer — which Exa bills for every result it summarizes. Affects sessions started afterwards.",
  // omp 19.5.0 (issue #1719, upstream #21775): omp's one-line description
  // cannot convey the no-fallback behavior when the chosen engine fails.
  "providers.webSearchProviderChoice":
    "Lets the model choose a configured engine from your web search chain for each web_search call. If the chosen engine fails, the call reports the failure instead of falling back to the rest of the chain. Changes apply to sessions started afterwards.",
  // omp 19.4.5 (issue #1608): the cadence also governs how fresh the quota
  // readouts omp-ui shows from omp's usage reports are — omp's own copy only
  // names its status line — and where usage comes from once polls are off.
  "usage.refreshInterval":
    "How often omp polls provider usage endpoints for the status-line quota and account ranking; the quota readouts omp-ui shows ride on the same reports. off stops background polls entirely — usage then comes only from response headers, /usage, and resets. An auth broker polls on its own schedule, unaffected. Changes apply to sessions started afterwards.",
  // omp 19.4.9 (issue #1622): omp's one-line description names the setting but
  // not what either member does, and the enum scrape carries only the values.
  "task.pendingJobs":
    "What happens when a subagent ends a turn while background bash jobs it started are still running. handoff (the default) returns its result at once and passes those jobs to the parent, which receives their results and a notice naming them — they then show in the Jobs pane under the parent session; eval cells, child agents and isolated runs keep holding their subagent until they settle. block refuses every turn end while any job runs, reminding the subagent each time to wait on its jobs or cancel them. Changes apply to sessions started afterwards.",
  // omp 19.4.10 (issue #1666): omp's copy names the relay CLI verbs; the row
  // needs to say what it does NOT affect — omp-ui's browser pane is an
  // embedded Electron view with its own CDP bridge, never the browser this
  // key names, and nothing in omp-ui runs browser-relay install/chill.
  "browser.relayBrowser":
    "Which browser `omp browser-relay install` registers the browse extension in and `omp browser-relay chill` restarts: auto (the default) picks Google Chrome when installed, else the first supported browser found; a named browser that is not installed is reported, never replaced by another. This names the browser-relay CLI's target — omp-ui's own browser pane is an embedded view with its own bridge and is unaffected. Changes apply to sessions started afterwards.",
  // omp 19.6.1 (issue #1753): opt-in watchdog for stalled waits.
  "wait.watchdog":
    "Interrupts long main-agent waits when a background job or subagent goes quiet, no update reaches you, or completed results are waiting to be processed (omp 19.6.1+). Off by default. Changes apply to sessions started afterwards.",
  // omp 19.7.0 (issue #1765): Gemini 3+ streamed tool arguments.
  "providers.geminiStreamToolArguments":
    "Streams Gemini 3+ tool-call arguments as they are generated on Vertex AI and Google AI Ultra, so long calls show progress instead of a silent stream. Off by default: long streamed calls fail as malformed far more often.",
  // omp 19.7.0 (issue #1765): image eviction step.
  "images.evictionStep":
    "Percent of the provider's image limit dropped at once when a conversation exceeds it (default 25). Larger steps drop more images at once but rewrite the cached prompt less often; 0 drops exactly the excess and breaks the prompt cache with every new image past the limit.",
  // omp 19.7.0 (issue #1765): separate animated agent cursor.
  "computer.agentCursor":
    "Show a separate animated cursor where the agent points, clicks, and drags; it never moves your pointer and is excluded from screenshots. Available on macOS, Windows, and composited X11 (not Wayland); applies to the next desktop session.",
  // omp 19.7.0 (issue #1765): immediate tool/MCP change application and its
  // prompt-cache cost.
  "context.applyToolChangesImmediately":
    "Apply tool and MCP enable/disable/connect changes immediately instead of holding them while the cache is warm. Each change rewrites the cached prompt prefix, so the next request pays full input price (a prompt cache break); off applies them at the next refresh, compaction, or /reload. Models with non-expiring prompt caches apply changes immediately either way.",
  // omp 19.7.1 (issue #1815): Antigravity CLI idle conversation cleanup.
  "providers.antigravity-cli.conversationSweep":
    "Runs a daily sweep that removes idle Antigravity CLI conversations after 14 days (default on). Off keeps saved conversations indefinitely. Changes apply to sessions started afterwards.",
  // omp 19.8.3 (issue #1835): renamed from providers.stencilDeltaTunnel
  // (omp 19.8.0, issue #1821); covers omp pass and pi-native gateways.
  "providers.deltaTunnel":
    "Sends only changed session content over a WebSocket delta tunnel after the first request to reduce upload size (default on), falling back to HTTP when disabled or declined. Covers omp pass (stencil) and transport: pi-native auth gateways. Changes apply to sessions started afterwards.",
  // omp 19.8.12 (issue #1901, upstream #23405)
  "auth.broker.extensions":
    "Off by default. On, omp auth-broker (serve, login, list) discovers installed plugin and extensions/ providers as a session does, so the broker logs in to, refreshes, and reports usage for their accounts through their oauth and usage hooks. Install the extension on the broker host; extensions are not run for !command API keys. omp-ui does not launch the auth broker, so this only edits its config. Changes apply to the next auth-broker / auth-gateway start.",
  "auth.gateway.extensions":
    "Off by default. On, omp auth-gateway serve loads extension providers so a provider whose login the broker holds is listed and routed like a bundled one; it otherwise ignores the host's models.yml. Extra extension files can also be passed with -e <path> on the CLI. omp-ui does not launch the auth gateway, so this only edits its config. Changes apply to the next auth-broker / auth-gateway start.",
  // omp 19.8.3 (issue #1836)
  extendedContext:
    "Opt in to larger model windows for models that offer them (default off); /extended-context on, off, or status does the same per session. Extended windows can carry long-context pricing tiers. Changes apply to sessions started afterwards.",
  // omp 19.8.3 (issue #1836)
  "plan.enabled":
    "Enable plan mode (default on). Off blocks native plan-mode entry. Changes apply to sessions started afterwards.",
  // omp 19.8.3 (issue #1836)
  "spotlight.experiment.enabled":
    "Turns the Spotlight experiment on for new and resumed sessions (default off). Every Spotlight request — tool-output shaping, find ranking, spotlight compaction, omp spot — checks it when sent, so turning it off stops them mid-session. A Stencil sign-in alone no longer enables Spotlight. PI_SPOTLIGHT_EXPERIMENT overrides it.",
  // omp 19.8.13 (issue #1904, upstream #24102)
  "spotlight.experiment.find":
    "On by default; only matters while Spotlight experiment enabled is on. Off preserves judge-based find ranking while Spotlight still shapes tool output. PI_SPOTLIGHT_FIND overrides it. Changes take effect on requests sent afterwards.",
  // omp 19.8.11 (issue #1891)
  "btw.inject":
    "When on (default), /btw answers can include an actionable steer you can send with Send as steer or Alt+I — a steer while the main session runs, else a new turn. RPC btw follows this setting when inject is omitted. Changes apply to sessions started afterwards.",
  // omp 19.8.15 (issue #1928)
  "btw.ternActions":
    "On by default. In Tern, /btw and aside answers can open new blocks, tabs, sessions, and files when you ask. They never run a command in them, or type into, move, or close blocks. Has no effect outside Tern.",
  // omp 19.8.16 (issue #1970)
  "compaction.snapcompactReminder":
    "Off by default. After each SnapCompact, reminds the model that it can grep and read earlier tool calls and output at history://current/archive.",
  // omp 19.8.10 (issue #1882)
  "providers.fireworksTier":
    "Serving lane for Fireworks and Fireworks Nexus requests: standard (default) or priority (higher reliability at peak traffic, higher price). Models without a Priority lane ignore this. Changes apply to sessions started afterwards.",
  // omp 19.8.7 (issue #1869)
  "task.capEffortAtParent":
    "Caps subagent reasoning effort at the parent session's level (default on). Disabling lets subagents exceed the parent's effort; explicit ^model:level tags stay uncapped.",
  // omp 19.8.7 (issue #1869)
  "tools.agentCursorStyle":
    "Animated cursor style for desktop computer use and the Chrome relay: raster (light arrow, default) or umbra (dark arrow).",
  // omp 19.8.9 (issue #1876)
  thinkingTitles:
    "Shows short live work titles instead of thinking summaries on supported Claude models (default off). Wins over thinkingProgressUpdates; hideThinkingBlock wins over both.",
  // omp 19.8.3 (issue #1836)
  "tools.artifactSpillThreshold":
    "KB of tool output above which output spills to a saved artifact instead of staying inline (default 50). Applies to bash/eval inline output. Changes apply to sessions started afterwards.",
  // omp 19.8.3 (issue #1836)
  "tools.artifactTailBytes":
    "KB of tail kept inline when output spills to an artifact (default 20). Changes apply to sessions started afterwards.",
  // omp 19.8.3 (issue #1836)
  "tools.artifactTailLines":
    "Max tail lines kept inline when output spills to an artifact (default 500). Changes apply to sessions started afterwards.",
  // omp 19.8.2 (issue #1827): live voice backend selector.
  "live.provider":
    "Backend for /live voice calls: auto (default) uses your Codex login when available and falls back to Stencil Cloud; codex or stencil forces that backend. A configured live.endpoint overrides this setting.",
  // omp 19.8.9 (issue #1878): live voice model selector on Stencil Cloud.
  "live.model":
    "Voice model on Stencil Cloud: GPT-Live 1.1 (default) or Grok Voice 3.0. Grok Voice uses this machine's microphone and speaker only and is unavailable for remote viewers.",
  // omp 19.4.1 / 19.8.0 (issue #1816): cross-reference modelRoles.speech.
  "speech.cloud":
    "Vocalize through cloud TTS models configured under Models → Model roles (modelRoles.speech) instead of local Phonon.",
  // omp 19.8.2 (issue #1827, #1828): mid-run message target.
  steeringTarget:
    "Where messages sent while the agent is working go: steer (default) delivers them directly to the main agent; aside routes them to a /btw side turn that answers beside the transcript and passes any refocus instruction to main. Applies to both terminal tabs and native transcript sessions (explicit Steer/Queue controls still override per message).",
  // omp 19.8.2 (issue #1827), flipped in omp 19.8.12 (issue #1899): text-based tool call parsing gate.
  "tools.textToolCalls":
    "Default off in omp 19.8.12+: reports every text-written tool call as failed without running it, and the first attempt asks whether to dangerously enable text tool calls for that model for good. tools.textToolCallModels overrides this per provider/model-id, and /text-tools on|off|reset|status manages the current model. true allows text tool calls for every model on hosts without known native tool calls; false refuses silently without asking. Project settings cannot turn them on, and hosts with known native tool calls never allow them. Changes apply to sessions started afterwards.",
  // omp 19.8.2 (issue #1827): inline edit recovery for text-tool-call models.
  "edit.recoverInlineEdits":
    "Recovers inline edits emitted in text by models that use text tool calls (default on). Follows tools.textToolCalls and the per-model allowlist: inline edit payloads written as text only run when the model's text tool calls are allowed. Changes apply to sessions started afterwards.",
  // omp 19.8.2 (issue #1827): MCP server namespacing threshold.
  "mcp.namespaceThreshold":
    "MCP servers exposing more tools than this threshold (default 12) present as one mcp-<server> Bash command with subcommands and an eval namespace instead of one command per tool. Changes apply to sessions started afterwards.",
  // omp 19.8.4 (issue #1843)
  "paste.autoFileThreshold":
    "Line count above which pastes save straight to a local:// file instead of opening omp's large-paste menu (default 2000; 0 disables auto-filing). Affects terminal tabs and standalone CLI runs; the native composer keeps pasted text in its draft editor. Changes apply to sessions started afterwards.",
  // omp 19.8.6 (issue #1853, upstream #23409)
  "live.idleStopMinutes":
    "Minutes without speech or agent work before a /live voice call auto-stops (default 10; 0 keeps calls open). Changes apply to sessions started afterwards.",
  // omp 19.8.6 (issue #1853)
  "task.promptCacheFanout":
    "When on (default off), subagents started together on OpenAI GPT-5.6+ write their shared system prompt to the prompt cache once and read it from there instead of each paying to write it. Changes apply to sessions started afterwards.",
  // omp 19.8.6 (issue #1853)
  "display.requestStatusDelaySeconds":
    "Seconds to wait before showing the stalled-reply request status line (waiting for a response, retrying, no data). Default is 60 seconds (up from 20). Affects PTY/terminal tabs and standalone CLI runs. Changes apply to sessions started afterwards.",
};

export function OmpPage({
  load,
  projectCwd,
  pendingKey,
  writeError,
  commit,
  retry,
}: {
  load: Load;
  projectCwd: string | null;
  pendingKey: string | null;
  writeError: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  retry: () => void;
}) {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const state = useStore((s) => s.state);
  const openCapabilitiesViewer = useStore((s) => s.openCapabilitiesViewer);
  const openSettings = useStore((s) => s.openSettings);
  const closeSettings = useStore((s) => s.closeSettings);
  if (load.status === "loading") {
    return (
      <Empty
        title="Reading omp configuration…"
        hint="Values, layers, and enum members come from omp's own config CLI."
      />
    );
  }

  // readOmpSettings itself never rejects — snapshot.error carries omp's own
  // failure — but the IPC hop still can, so both land in the same treatment.
  const failure =
    load.status === "error"
      ? load.message
      : load.snapshot.error !== null
        ? load.snapshot.error
        : null;
  // The `status` check rides along so the destructure below narrows: an error
  // load carries no snapshot, and a loaded one can still report `error`.
  if (failure !== null || load.status !== "loaded") {
    const missing = failure === OMP_MISSING;
    return (
      <Empty
        title="Could not read omp's configuration"
        hint={
          missing
            ? "omp is not installed, so there is nothing to configure yet."
            : (failure ?? undefined)
        }
        action={
          <div className="flex items-center gap-2">
            <Button size="xs" onClick={retry}>
              Retry
            </Button>
            {missing && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => openSettings("updates")}
              >
                Install omp from the Updates page
              </Button>
            )}
          </div>
        }
      />
    );
  }

  const { snapshot } = load;
  const byKey = new Map<string, OmpSettingEntry>(
    snapshot.entries.map((e) => [e.key, e]),
  );
  const rolesEntry = byKey.get(OMP_MODEL_ROLES_KEY);

  const tab =
    activeTabId === null
      ? undefined
      : tabs.find((tab) => tab.tabId === activeTabId);
  // The manager pins to the focused tab, so it resolves at that session's own
  // working tree — a worktree session's checkout (#325).
  const scopeCwd = tab === undefined ? undefined : sessionCwd(findRecord(state, tab.tabId));
  const mcpReady = scopeCwd !== undefined && scopeCwd !== "";

  return (
    <div className="pb-1.5">
      {projectCwd === null && (
        <p className="px-4 pt-3 text-xs text-ink-faint">
          No session focused — showing omp's global configuration.
        </p>
      )}
      {writeError !== null && (
        <p className="mx-4 mt-3 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
          {writeError}
        </p>
      )}

      <SpendCapSection
        warnEntry={byKey.get(SESSION_WARN_COST_KEY)}
        maxEntry={byKey.get(SESSION_MAX_COST_KEY)}
        projectCwd={projectCwd}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      {rolesEntry !== undefined && (
        <ModelRolesSection
          entry={rolesEntry}
          storageEntry={byKey.get(OMP_MODEL_ROLE_STORAGE_KEY)}
          pendingKey={pendingKey}
          commit={commit}
        />
      )}

      <SubagentModelsSection
        entry={byKey.get(OMP_SUBAGENT_MODELS_KEY)}
        projectCwd={projectCwd}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      <SubagentConcurrencySection
        entry={byKey.get(OMP_MAX_CONCURRENCY_KEY)}
        projectCwd={projectCwd}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      <ApprovalModeSection
        entry={byKey.get(APPROVAL_SETTING_KEY)}
        projectCwd={projectCwd}
        tabId={activeTabId}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      <ComputerControlSection
        entry={byKey.get(TOOL_APPROVAL_POLICIES_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <RestrictedFoldersSection
        entry={byKey.get(RESTRICTED_FOLDERS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <ToolInterceptorSection
        enabledEntry={byKey.get(TOOL_INTERCEPTOR_ENABLED_KEY)}
        rulesEntry={byKey.get(TOOL_INTERCEPTOR_RULES_KEY)}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      <ContextFilesSection
        entry={byKey.get(CONTEXT_FILES_EXTRA_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <UnpausedProvidersSection
        entry={byKey.get(UNPAUSED_PROVIDERS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <AuthEncryptSection
        entry={byKey.get(AUTH_ENCRYPT_KEY)}
        pendingKey={pendingKey}
        commit={commit}
        retry={retry}
      />

      <AgentPrewalkAutoSection
        entry={byKey.get(AGENT_PREWALK_AUTO_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <LiveVoiceSection
        providerEntry={byKey.get(LIVE_PROVIDER_SETTING_KEY)}
        modelEntry={byKey.get(LIVE_MODEL_SETTING_KEY)}
        entry={byKey.get(LIVE_VOICE_SETTING_KEY)}
        speechCloudEntry={byKey.get(SPEECH_CLOUD_SETTING_KEY)}
        speechSpeedEntry={byKey.get(SPEECH_SPEED_SETTING_KEY)}
        localSpeedEntry={byKey.get(TTS_LOCAL_SPEED_SETTING_KEY)}
        sleepPreventionEntry={byKey.get(LIVE_SLEEP_PREVENTION_SETTING_KEY)}
        inputDeviceEntry={byKey.get(LIVE_INPUT_DEVICE_KEY)}
        outputDeviceEntry={byKey.get(LIVE_OUTPUT_DEVICE_KEY)}
        echoCancellationEntry={byKey.get(LIVE_ECHO_CANCELLATION_KEY)}
        noiseSuppressionEntry={byKey.get(LIVE_NOISE_SUPPRESSION_KEY)}
        autoGainEntry={byKey.get(LIVE_AUTO_GAIN_KEY)}
        idleStopMinutesEntry={byKey.get(LIVE_IDLE_STOP_MINUTES_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <StatusLineSection
        entry={byKey.get(STATUS_LINE_SEGMENT_OPTIONS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <ComposerPredictionSection
        masterEntry={byKey.get(COMPOSER_PREDICTIONS_KEY)}
        alternativesEntry={byKey.get(COMPOSER_PREDICTION_ALTERNATIVES_KEY)}
        timeoutEntry={byKey.get(COMPOSER_PREDICTION_TIMEOUT_MS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <UsageDisplaySection
        enabledEntry={byKey.get(DISPLAY_USAGE_ENABLED_KEY)}
        itemsEntry={byKey.get(DISPLAY_USAGE_ITEMS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.4.11's step captions (issue #1689): on omp 19.6.0+, PTY tabs
          also need display.usage.enabled on with at least one request.* item
          (upstream's requestUsageShown condition). */}
      <StepSummariesSection
        tokenUsageEntry={byKey.get(DISPLAY_SHOW_TOKEN_USAGE_KEY)}
        usageEnabledEntry={byKey.get(DISPLAY_USAGE_ENABLED_KEY)}
        usageItemsEntry={byKey.get(DISPLAY_USAGE_ITEMS_KEY)}
        stepSummariesEntry={byKey.get(DISPLAY_STEP_SUMMARIES_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.4.3's two string-array rosters (issue #1576): shared editor —
          the generic row would show each as a read-only JSON span. */}
      <StringListSettingSection
        title={MCP_SERVER_ROSTER_SETTING_GROUP.title}
        description="mcp.allowedServers scopes every session to the servers it names (the config twin of --only-mcp); empty loads every discovered server. mcp.acpServers names on-disk servers omp acp sessions load alongside the host's mcpServers. Edits write the global layer."
        rows={[
          {
            entry: byKey.get(MCP_ALLOWED_SERVERS_KEY),
            label: MCP_ALLOWED_SERVERS_KEY,
            placeholder: "context7",
          },
          {
            entry: byKey.get(MCP_ACP_SERVERS_KEY),
            label: MCP_ACP_SERVERS_KEY,
            placeholder: "filesystem",
          },
        ]}
        pendingKey={pendingKey}
        commit={commit}
      />

      <StringListSettingSection
        title={EVAL_ENV_PASSTHROUGH_SETTING_GROUP.title}
        description="Extra environment variable names and prefixes Python eval kernels inherit (omp 19.4.3+); provider API keys stay blocked either way. Applies from the next kernel start. Edits write the global layer."
        rows={[
          {
            entry: byKey.get(EVAL_ENV_PASSTHROUGH_NAMES_KEY),
            label: EVAL_ENV_PASSTHROUGH_NAMES_KEY,
            placeholder: "ST_AGENT",
          },
          {
            entry: byKey.get(EVAL_ENV_PASSTHROUGH_PREFIXES_KEY),
            label: EVAL_ENV_PASSTHROUGH_PREFIXES_KEY,
            placeholder: "ATRIUM_",
          },
        ]}
        pendingKey={pendingKey}
        commit={commit}
      />

      <EffortCeilingsSection
        entry={byKey.get(TASK_MAX_EFFORT_BY_MODEL_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      <TextToolCallModelsSection
        entry={byKey.get(TOOL_TEXT_TOOL_CALL_MODELS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.4.9's per-agent MCP access record (issue #1622): record-valued,
          so the generic row would show it as a read-only JSON span — one field
          per discovered agent writes the whole record back (ADR-0031). */}
      <AgentMcpSection
        entry={byKey.get(TASK_AGENT_MCP_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.4.10's per-agent cache-retention record (issue #1666):
          record-valued, so the generic row would show it as a read-only JSON
          span — one select per discovered agent writes the whole record back
          (ADR-0031). */}
      <AgentCacheRetentionSection
        entry={byKey.get(TASK_AGENT_CACHE_RETENTION_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.8.13's per-agent Spotlight overrides record (issue #1904):
          record-valued, so one select per discovered agent writes the whole
          global record back (ADR-0031). */}
      <AgentSpotlightSection
        entry={byKey.get(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {/* omp 19.4.8's continue-shortcut roster (issue #1616): array-valued, so
          the generic row would show it as a read-only JSON span — two switches
          stand in for `.` and `c`, omp's only valid members. */}
      <ContinueShortcutsSection
        entry={byKey.get(INPUT_CONTINUE_SHORTCUTS_KEY)}
        pendingKey={pendingKey}
        commit={commit}
      />

      {OMP_SETTING_GROUPS.map((group) => {
        const entries = group.keys
          .map((key) => byKey.get(key))
          .filter((e): e is OmpSettingEntry => e !== undefined);
        // A future omp may drop a whole group; an empty section is noise.
        if (entries.length === 0) return null;
        return (
          <section key={group.title} className="px-4 pt-3">
            <Label>{group.title}</Label>
            {group.description !== undefined && (
              <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
                {group.description}
              </p>
            )}
            <div className="mt-1 divide-y divide-line-soft">
              {entries.map((entry) => (
                <Row
                  key={entry.key}
                  title={entry.key}
                  hint={
                    ROW_HINTS[entry.key] ?? entry.description
                  }
                  badge={layerBadge(entry.layer)}
                >
                  <SettingControl
                    entry={entry}
                    pendingKey={pendingKey}
                    commit={commit}
                  />
                </Row>
              ))}
            </div>
          </section>
        );
      })}

      {/* omp 19.4's /schedule is interactive-TUI/CLI only: no RPC surface
          (issue #1462), so omp-ui can only document it until upstream exposes
          the scheduler over RPC. */}
      <p className="px-4 pt-3 text-xs text-ink-faint">
        omp 19.4 adds{" "}
        <span className="font-mono">/schedule &lt;when&gt; &lt;prompt&gt;</span>{" "}
        to send a prompt later — after a duration, at a clock time, or when the
        provider's usage limit resets. The scheduler runs only in omp's
        interactive TUI (a PTY/terminal tab or standalone CLI), where{" "}
        <span className="font-mono">/schedule</span> lists pending prompts,{" "}
        <span className="font-mono">/schedule cancel &lt;id&gt;|all</span>{" "}
        cancels them, and the status line counts down to the next one. Native
        transcript tabs run omp in RPC mode, which exposes neither{" "}
        <span className="font-mono">/schedule</span> nor its scheduler.
      </p>

      {/* omp 19.4.2's redo chord (issue #1552): a keybinding, not a config
          setting — it lives in keybindings.yml, so `omp config` neither reads
          nor writes it and the page carries no row for it. */}
      <p className="px-4 pt-3 text-xs text-ink-faint">
        omp 19.4.2 adds prompt-editor redo (Vim mode off), bound to{" "}
        <span className="font-mono">Ctrl+^</span> by default. It is a keybinding,
        not a setting: remap it as{" "}
        <span className="font-mono">tui.editor.redo: ctrl+shift+z</span> in{" "}
        <span className="font-mono">keybindings.yml</span> next to the config
        file above — there is no{" "}
        <span className="font-mono">omp config</span> key for it.
      </p>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="text-xs text-ink-faint">
          MCP servers resolve per project from native and translated tool configs (issue #36); the global list applies to every project.
        </p>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            disabled={!mcpReady}
            title={mcpReady ? undefined : "Focus a session tab first — the viewer pins to it"}
            onClick={() => {
              if (tab === undefined || scopeCwd === undefined) return;
              // One modal at a time: stacked Escape listeners would close both.
              closeSettings();
              openCapabilitiesViewer(scopeCwd, tab.tabId, "mcp");
            }}
          >
            Session capabilities
          </Button>
          <Button size="xs" onClick={() => { closeSettings(); openCapabilitiesViewer(null, undefined, "mcp"); }}>
            Global MCP servers…
          </Button>
        </div>
      </div>
    </div>
  );
}

export function OmpFooter({ agentDir, anyLive }: FooterContext) {
  // Load-bearing per ADR-0005: where writes land, which layer wins, and when
  // they take effect. omp 19.4 preserves YAML comments on write (#21119), but
  // older omp releases and fallback YAML rewrites may still drop them.
  return (
    <p>
      Writes go to omp's global config (
      <span className="font-mono">{agentDir ?? "…"}/config.yml</span>
      {"); a project's "}
      <span className="font-mono">.omp/config.yml</span>
      {" still wins and is shown as "}
      <span className="font-mono">Project</span>
      . omp binds model roles and the advisor at process start — changes take effect on the next session spawn.
      {anyLive && " Restart a session from its MCP panel to apply now."}
      {" Older omp releases (and fallback YAML rewrites) may drop comments in config.yml."}
    </p>
  );
}

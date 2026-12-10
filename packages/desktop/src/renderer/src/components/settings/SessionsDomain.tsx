import { useEffect, useState } from "react";
import {
  SETTLED_RETENTION_DAY_MS,
  SETTLED_RETENTION_DEFAULT_DAYS,
  SETTLED_RETENTION_MAX_DAYS,
  SETTLED_RETENTION_MIN_DAYS,
} from "@omp-ui/core/settled-retention-constants";
import {
  AGENT_PREWALK_AUTO_KEY,
  CONTEXT_FILES_EXTRA_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { AdvisorRosterEditor } from "../AdvisorRoster";
import { ProjectIconSection } from "../ProjectIconSection";
import { ChoiceCapsule, Label, Switch } from "../ui";
import { AgentPrewalkAutoSection } from "./AgentPrewalkAutoSection";
import { ContextFilesSection } from "./ContextFilesSection";
import {
  AGENT_MODE_OPTIONS,
  CompactionMethodPicker,
  HIBERNATE_IDLE_OPTIONS,
  PLAN_FORMAT_OPTIONS,
  SESSION_MODE_OPTIONS,
  STALL_ABORT_OPTIONS,
  WORKSPACE_POLICY_OPTIONS,
} from "./GeneralPage";
import {
  OmpSettingGroupBlocks,
  OmpStatusBanner,
  ompEntriesByKey,
  type DomainViewContext,
} from "./omp-helpers";
import {
  ProjectBrowserSection,
  ProjectWorkspaceSection,
} from "./ProjectWorkspaceSection";
import { Row } from "./rows";

export function SessionsDomain({ ctx }: { ctx: DomainViewContext }) {
  const state = useStore((s) => s.state);
  const setDefaultMode = useStore((s) => s.setDefaultMode);
  const setDefaultAgentMode = useStore((s) => s.setDefaultAgentMode);
  const setWorkspacePolicy = useStore((s) => s.setWorkspacePolicy);
  const setPlanFormat = useStore((s) => s.setPlanFormat);
  const compactionMethods = useStore((s) => s.compactionMethods);
  const ensureCompactionMethods = useStore((s) => s.ensureCompactionMethods);
  const setDefaultCompactionMethod = useStore((s) => s.setDefaultCompactionMethod);
  const setHibernateIdleMinutes = useStore((s) => s.setHibernateIdleMinutes);
  const setAutoSettleMergedPullRequests = useStore((s) => s.setAutoSettleMergedPullRequests);
  const setSettledRetentionDays = useStore((s) => s.setSettledRetentionDays);
  const storedRetentionDays = state?.settledRetentionDays;
  const retentionEnabled = storedRetentionDays !== null && storedRetentionDays !== undefined;
  const [lastEnabledDays, setLastEnabledDays] = useState<number>(
    typeof storedRetentionDays === "number" ? storedRetentionDays : SETTLED_RETENTION_DEFAULT_DAYS,
  );
  const [daysDraft, setDaysDraft] = useState<string | null>(null);

  useEffect(() => {
    if (typeof storedRetentionDays === "number") {
      setLastEnabledDays(storedRetentionDays);
    }
  }, [storedRetentionDays]);

  const commitRetentionDays = (raw: string): void => {
    setDaysDraft(null);
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed < SETTLED_RETENTION_MIN_DAYS) return;
    const clamped = Math.min(SETTLED_RETENTION_MAX_DAYS, parsed);
    setLastEnabledDays(clamped);
    if (clamped !== storedRetentionDays) {
      void setSettledRetentionDays(clamped);
    }
  };

  const graceFloorMs = state?.settledRetentionGraceFloorMs ?? null;
  const graceEndMs =
    retentionEnabled && graceFloorMs !== null
      ? graceFloorMs + storedRetentionDays * SETTLED_RETENTION_DAY_MS
      : null;
  const activeGraceDate =
    graceEndMs !== null && graceEndMs > Date.now()
      ? new Date(graceEndMs).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;
  const retentionHint =
    activeGraceDate !== null
      ? `Delete settled sessions after this many days to keep the Settled list from growing without bound. Pinned sessions, routine runs, sessions with scheduled prompts, and sessions with uncommitted worktree changes are exempt. Existing settled sessions will not be pruned before ${activeGraceDate}.`
      : "Delete settled sessions after this many days to keep the Settled list from growing without bound. Pinned sessions, routine runs, sessions with scheduled prompts, and sessions with uncommitted worktree changes are exempt.";
  const setStreamStallAbortSeconds = useStore((s) => s.setStreamStallAbortSeconds);
  const setStallAutoContinue = useStore((s) => s.setStallAutoContinue);
  const setSkipDeleteConfirmation = useStore((s) => s.setSkipDeleteConfirmation);
  const setSkipTerminateConfirmation = useStore((s) => s.setSkipTerminateConfirmation);
  const setAdvisorAutoReply = useStore((s) => s.setAdvisorAutoReply);
  const setDefaultAdvisor = useStore((s) => s.setDefaultAdvisor);
  const setDefaultAutoThinking = useStore((s) => s.setDefaultAutoThinking);

  const showContext =
    ctx.scope === "global" && (ctx.subTab === "all" || ctx.subTab === "context");

  useEffect(() => {
    if (showContext) void ensureCompactionMethods();
  }, [showContext, ensureCompactionMethods]);

  if (ctx.scope === "project") {
    if (ctx.project === null) return null;
    if (ctx.subTab === "advisors") {
      return (
        <section
          data-setting-id="project-advisors"
          aria-labelledby="project-settings-advisors"
          className="pb-3"
        >
          <h3 id="project-settings-advisors" className="px-4 pt-4 text-sm font-semibold text-ink">
            Advisors
          </h3>
          <AdvisorRosterEditor scopeCwd={ctx.project.path} instanceId={ctx.instanceId} />
          <p className="px-4 pt-2 text-xs text-ink-faint">
            Edits omp's WATCHDOG.yml. Running sessions pick up changes on restart.
          </p>
        </section>
      );
    }
    if (ctx.subTab === "browser") {
      return (
        <div className="divide-y divide-line-soft">
          <ProjectBrowserSection project={ctx.project} instanceId={ctx.instanceId} />
          <div data-setting-id="project-icon">
            <ProjectIconSection project={ctx.project} instanceId={ctx.instanceId} />
          </div>
        </div>
      );
    }
    return <ProjectWorkspaceSection project={ctx.project} instanceId={ctx.instanceId} />;
  }

  const mode = state?.defaultMode ?? "pty";
  const agentMode = state?.defaultAgentMode ?? "plan";
  const workspacePolicy = state?.workspacePolicy ?? "auto";
  const planFormat = state?.planFormat ?? "html";
  const defaultCompactionMethod = state?.defaultCompactionMethod ?? null;
  const byKey = ompEntriesByKey(ctx.load);

  const showDefaults = ctx.subTab === "all" || ctx.subTab === "defaults";
  const showLifecycle = ctx.subTab === "all" || ctx.subTab === "lifecycle";

  return (
    <div className="pb-3">
      {showDefaults && (
        <section className="px-4 pt-3">
          {ctx.subTab === "all" && <Label>Defaults</Label>}
          <div className="divide-y divide-line-soft">
            <Row
              settingId="default-session-mode"
              title="Default session mode"
              hint="How a new session opens — an embedded terminal, or the native transcript."
            >
              <ChoiceCapsule
                label="Default session mode"
                value={mode}
                options={SESSION_MODE_OPTIONS}
                onChange={(value) => void setDefaultMode(value)}
                optionClassName="tab-label px-2"
              />
            </Row>
            <Row
              settingId="default-agent-mode"
              title="Default agent mode"
              hint="How a new native session starts — read-only Plan, or write-enabled Build."
            >
              <ChoiceCapsule
                label="Default agent mode"
                value={agentMode}
                options={AGENT_MODE_OPTIONS}
                onChange={(value) => void setDefaultAgentMode(value)}
                optionClassName="tab-label px-2"
              />
            </Row>
            <Row
              settingId="default-workspace"
              title="Default workspace"
              hint="Shared checkout for a lone session or Plan mode; automatic worktree when another Build session is active."
            >
              <ChoiceCapsule
                label="Default workspace"
                value={workspacePolicy}
                options={WORKSPACE_POLICY_OPTIONS}
                onChange={(value) => void setWorkspacePolicy(value)}
                optionClassName="tab-label px-2"
              />
            </Row>
            <Row
              settingId="plan-format"
              title="Plan format"
              hint="How the agent writes proposed plans for review. HTML renders rich diagrams, mockups, and tables in a sandboxed preview; Markdown is lighter text. Applies to sessions started afterwards."
            >
              <ChoiceCapsule
                label="Plan format"
                value={planFormat}
                options={PLAN_FORMAT_OPTIONS}
                onChange={(value) => void setPlanFormat(value)}
                optionClassName="tab-label px-2"
              />
            </Row>
            <Row
              settingId="default-auto-thinking"
              title="Default auto thinking"
              hint="While on, new sessions start on omp's automatic thinking selector, which resolves each prompt to a level in the model's own ladder, regardless of the thinking level the project remembers; a manual pick holds for that session only. Forked sessions start on auto too. With it off, the remembered level seeds new sessions again."
            >
              <Switch
                on={state?.defaultAutoThinking === true}
                onChange={(next) => void setDefaultAutoThinking(next)}
                label="Default auto thinking"
              />
            </Row>
          </div>
        </section>
      )}

      {showLifecycle && (
        <div className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}>
          <section className="px-4 pt-3">
            {ctx.subTab === "all" && <Label>Lifecycle &amp; stalls</Label>}
            <div className="divide-y divide-line-soft">
              <Row
                settingId="hibernate-idle"
                title="Hibernate idle sessions"
                hint="Off by default: a native session stays live until you stop it by hand. When a window is set, the agent process of a native session quiet this long is stopped. The tab you are looking at, each project's most recently active session, and terminal tabs are never hibernated. Its transcript stays on disk; resuming the session continues it."
              >
                <ChoiceCapsule
                  label="Hibernate idle sessions"
                  value={state?.hibernateIdleMinutes ?? 0}
                  options={HIBERNATE_IDLE_OPTIONS}
                  onChange={(value) => void setHibernateIdleMinutes(value)}
                  optionClassName="tab-label px-2"
                />
              </Row>
              <Row
                settingId="auto-settle-pr"
                title="Settle sessions when their pull requests merge"
                hint="When every linked pull request for a worktree session merges, omp-ui settles the session automatically (with Undo). Can be overridden per session."
              >
                <Switch
                  on={state?.autoSettleMergedPullRequests ?? true}
                  onChange={(next) => void setAutoSettleMergedPullRequests(next)}
                  label="Settle sessions when their pull requests merge"
                />
              </Row>
              <Row
                settingId="settled-retention"
                title="Auto-prune settled sessions"
                hint={retentionHint}
              >
                <div className="flex items-center gap-2">
                  {retentionEnabled && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        aria-label="Days before pruning settled sessions"
                        min={SETTLED_RETENTION_MIN_DAYS}
                        max={SETTLED_RETENTION_MAX_DAYS}
                        step={1}
                        value={daysDraft ?? String(storedRetentionDays)}
                        onChange={(e) => setDaysDraft(e.target.value)}
                        onBlur={(e) => commitRetentionDays(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            commitRetentionDays(e.currentTarget.value);
                            e.currentTarget.blur();
                          } else if (e.key === "Escape") {
                            setDaysDraft(null);
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-20 rounded-md border border-line bg-void px-2 py-1 text-right font-mono text-xs text-ink outline-none focus:border-ink-mid"
                      />
                      <span className="text-xs text-ink-dim">days</span>
                    </div>
                  )}
                  <Switch
                    on={retentionEnabled}
                    onChange={(next) => {
                      setDaysDraft(null);
                      void setSettledRetentionDays(next ? lastEnabledDays : null);
                    }}
                    label="Auto-prune settled sessions"
                  />
                </div>
              </Row>
              <Row
                settingId="stream-stall-watchdog"
                title="Stream-stall watchdog"
                hint="Aborts a running turn that stays silent for this long so the session does not hang forever."
              >
                <ChoiceCapsule
                  label="Stall watchdog"
                  value={state?.streamStallAbortSeconds ?? 600}
                  options={STALL_ABORT_OPTIONS}
                  onChange={(value) => void setStreamStallAbortSeconds(value)}
                  optionClassName="tab-label px-2"
                />
              </Row>
              <Row
                settingId="stall-auto-continue"
                title="Stall auto-continue"
                hint="Sends a bounded continuation after a turn aborts from a stream stall."
              >
                <Switch
                  on={state?.stallAutoContinue ?? true}
                  onChange={(next) => void setStallAutoContinue(next)}
                  label="Stall auto-continue"
                />
              </Row>
              <Row
                settingId="skip-delete-confirmation"
                title="Skip the delete confirmation"
                hint="Deleting a session erases its whole lineage dir and every plan implementation descendant; skipping removes the warning. A delete that removes a worktree checkout still asks."
              >
                <Switch
                  on={state?.skipDeleteConfirmation === true}
                  onChange={(next) => void setSkipDeleteConfirmation(next)}
                  label="Skip the delete confirmation"
                />
              </Row>
              <Row
                settingId="skip-settle-confirmation"
                title="Skip the confirmation before settling a running session"
                hint="Settling a session mid-turn stops its process and interrupts the turn; the session stays resumable. Skipping settles running sessions immediately."
              >
                <Switch
                  on={state?.skipTerminateConfirmation === true}
                  onChange={(next) => void setSkipTerminateConfirmation(next)}
                  label="Skip the confirmation before settling a running session"
                />
              </Row>
            </div>
          </section>

          <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
          {ctx.load.status === "loaded" && ctx.load.snapshot.error === null && (
            <>
              <OmpSettingGroupBlocks
                titles={["Background jobs", "Notices", "Misc"]}
                byKey={byKey}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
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
            </>
          )}
        </div>
      )}

      {showContext && (
        <div className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}>
          <section className="px-4 pt-3">
            {ctx.subTab === "all" && <Label>Context &amp; advisor</Label>}
            <div className="divide-y divide-line-soft">
              <Row
                settingId="default-compaction-method"
                title="Default compaction method"
                hint="Preferred first compaction method for new native sessions; Default lets omp decide."
                stacked
              >
                <CompactionMethodPicker
                  value={defaultCompactionMethod}
                  load={compactionMethods}
                  onSelect={(method) => void setDefaultCompactionMethod(method)}
                />
              </Row>
              <Row
                settingId="advisor-auto-reply"
                title="Advisor auto-reply"
                hint="An advisor comment that lands after the turn ends is answered automatically; off leaves it sitting in the transcript."
              >
                <Switch
                  on={state?.advisorAutoReply ?? true}
                  onChange={(next) => void setAdvisorAutoReply(next)}
                  label="Advisor auto-reply"
                />
              </Row>
              <Row
                settingId="default-advisor"
                title="Default advisor"
                hint="Start new sessions with the advisor running. Projects with a remembered advisor keep their own last-used state."
              >
                <Switch
                  on={state?.defaultAdvisor === true}
                  onChange={(next) => void setDefaultAdvisor(next)}
                  label="Default advisor"
                />
              </Row>
            </div>
          </section>

          {!showLifecycle && (
            <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
          )}
          {ctx.load.status === "loaded" && ctx.load.snapshot.error === null && (
            <>
              <OmpSettingGroupBlocks
                titles={["Context"]}
                byKey={byKey}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
              <div data-setting-id={`omp:${CONTEXT_FILES_EXTRA_KEY}`}>
                <ContextFilesSection
                  entry={byKey.get(CONTEXT_FILES_EXTRA_KEY)}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                />
              </div>
              <div data-setting-id={`omp:${AGENT_PREWALK_AUTO_KEY}`}>
                <AgentPrewalkAutoSection
                  entry={byKey.get(AGENT_PREWALK_AUTO_KEY)}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                />
              </div>
              <OmpSettingGroupBlocks
                titles={["Sharpshooter", "Advisor"]}
                byKey={byKey}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

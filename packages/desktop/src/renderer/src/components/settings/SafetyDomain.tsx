import {
  APPROVAL_SETTING_KEY,
  AUTH_ENCRYPT_KEY,
  RESTRICTED_FOLDERS_KEY,
  TOOL_APPROVAL_POLICIES_KEY,
  TOOL_TEXT_TOOL_CALL_MODELS_KEY,
  TOOL_INTERCEPTOR_ENABLED_KEY,
  TOOL_INTERCEPTOR_RULES_KEY,
  TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { IS_ELECTRON } from "../../lib/platform";
import { findRecord, sessionCwd, useStore } from "../../store";
import { CHAT_SCOPE_CWD } from "./catalog";
import { SkillsScopePanel, ToolsScopePanel } from "../CapabilitiesViewer";
import { Button, Label, Switch } from "../ui";
import { AgentSpotlightSection } from "./AgentSpotlightSection";
import { ApprovalModeSection } from "./ApprovalModeSection";
import { AuthEncryptSection } from "./AuthEncryptSection";
import { ComputerControlSection } from "./ComputerControlSection";
import { McpPreferencesSection } from "./McpPreferencesSection";
import { HostToolsOverrideSection } from "./HostToolsOverrideSection";
import {
  OmpSettingGroupBlocks,
  OmpStatusBanner,
  ompEntriesByKey,
  type DomainViewContext,
} from "./omp-helpers";
import { RestrictedFoldersSection } from "./RestrictedFoldersSection";
import { Row } from "./rows";
import { TextToolCallModelsSection } from "./TextToolCallModelsSection";
import { ToolInterceptorSection } from "./ToolInterceptorSection";

export function SafetyDomain({ ctx }: { ctx: DomainViewContext }) {
  const state = useStore((s) => s.state);
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const openCapabilitiesViewer = useStore((s) => s.openCapabilitiesViewer);
  const closeSettings = useStore((s) => s.closeSettings);
  const setDeviceAgentAccess = useStore((s) => s.setDeviceAgentAccess);
  const setRenderUiAgentAccess = useStore((s) => s.setRenderUiAgentAccess);
  const setRenderHtmlAgentAccess = useStore((s) => s.setRenderHtmlAgentAccess);
  const setSessionToolsAgentAccess = useStore((s) => s.setSessionToolsAgentAccess);
  const setProjectToolsAgentAccess = useStore((s) => s.setProjectToolsAgentAccess);
  const setThemeAgentAccess = useStore((s) => s.setThemeAgentAccess);
  const setIssueAgentAccess = useStore((s) => s.setIssueAgentAccess);
  const setSecretAgentAccess = useStore((s) => s.setSecretAgentAccess);
  const setEditorAllowOutsideProject = useStore((s) => s.setEditorAllowOutsideProject);

  const byKey = ompEntriesByKey(ctx.load);
  const ompReady = ctx.load.status === "loaded" && ctx.load.snapshot.error === null;

  if (ctx.scope === "project") {
    if (ctx.project === null) return null;
    if (ctx.subTab === "skills") {
      return (
        <section
          data-setting-id="project-skills"
          aria-labelledby="project-settings-skills"
          className="pb-3"
        >
          <h3 id="project-settings-skills" className="px-4 pt-4 text-sm font-semibold text-ink">
            Skills
          </h3>
          <SkillsScopePanel scopeCwd={ctx.project.path} instanceId={ctx.instanceId} />
          <p className="px-4 pt-2 text-xs text-ink-faint">
            Files and settings at this project's scope — switches write .omp/config.yml here; changes apply to sessions started afterwards.
          </p>
        </section>
      );
    }
    if (ctx.subTab === "host-tools") {
      return (
        <section
          data-setting-id="project-host-tools"
          aria-labelledby="project-settings-host-tools"
          className="pb-3"
        >
          <h3 id="project-settings-host-tools" className="px-4 pt-4 text-sm font-semibold text-ink">
            Host tools
          </h3>
          <HostToolsOverrideSection project={ctx.project} instanceId={ctx.instanceId} />
        </section>
      );
    }
    if (ctx.subTab === "tools") {
      // The Chat scope (issue #1579) reuses the same rows but reads/writes the
      // registry's chat-only tool map, never this "project's" .omp/config.yml.
      const chatMode = ctx.project.path === CHAT_SCOPE_CWD;
      return (
        <section
          data-setting-id="project-tools"
          aria-labelledby="project-settings-tools"
          className="pb-3"
        >
          <h3 id="project-settings-tools" className="px-4 pt-4 text-sm font-semibold text-ink">
            Tools
          </h3>
          {chatMode ? (
            <>
              <ToolsScopePanel chatMode scopeCwd={null} instanceId={ctx.instanceId} />
              <p className="px-4 pt-2 text-xs text-ink-faint">
                Tool enable settings for chats only; they apply to chats started or resumed afterwards.
              </p>
            </>
          ) : (
            <>
              <ToolsScopePanel scopeCwd={ctx.project.path} instanceId={ctx.instanceId} />
              <p className="px-4 pt-2 text-xs text-ink-faint">
                Tool enable settings for this project&apos;s scope; they apply to sessions started afterwards.
              </p>
            </>
          )}
        </section>
      );
    }
    if (ctx.subTab === "approval") {
      if (ctx.instanceId !== null) {
        return (
          <p className="px-4 py-4 text-xs text-ink-faint">
            Tool approval overrides edit this host's local .omp/config.yml and are only available for projects on this computer.
          </p>
        );
      }
      return (
        <div data-setting-id="project-approval" className="pb-3">
          <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
          {ompReady && (
            <ApprovalModeSection
              entry={byKey.get(APPROVAL_SETTING_KEY)}
              projectCwd={ctx.project.path}
              tabId={activeTabId}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
              retry={ctx.retry}
              forcedScope="project"
            />
          )}
        </div>
      );
    }

    return (
      <section
        data-setting-id="project-mcp"
        aria-labelledby="project-settings-mcp"
        className="pb-3"
      >
        <h3 id="project-settings-mcp" className="px-4 pt-4 text-sm font-semibold text-ink">
          MCP servers
        </h3>
        <McpPreferencesSection scope="project" project={ctx.project} instanceId={ctx.instanceId} />
      </section>
    );
  }

  const tab =
    activeTabId === null ? undefined : tabs.find((t) => t.tabId === activeTabId);
  const scopeCwd = tab === undefined ? undefined : sessionCwd(findRecord(state, tab.tabId));
  const mcpReady = scopeCwd !== undefined && scopeCwd !== "";

  const showApprovals = ctx.subTab === "all" || ctx.subTab === "approvals";
  const showMcp = ctx.subTab === "all" || ctx.subTab === "mcp";
  const showRuntime = ctx.subTab === "all" || ctx.subTab === "runtime";
  const showHostAccess = ctx.subTab === "all" || ctx.subTab === "host-access";

  return (
    <div className="pb-3">
      {(showApprovals || showRuntime) && (
        <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
      )}

      {showApprovals && ompReady && (
        <div>
          <div data-setting-id={`omp:${APPROVAL_SETTING_KEY}`}>
            <ApprovalModeSection
              entry={byKey.get(APPROVAL_SETTING_KEY)}
              projectCwd={ctx.projectCwd}
              tabId={activeTabId}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
              retry={ctx.retry}
              forcedScope="global"
            />
          </div>
          <div data-setting-id={`omp:${TOOL_APPROVAL_POLICIES_KEY}`}>
            <ComputerControlSection
              entry={byKey.get(TOOL_APPROVAL_POLICIES_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </div>
          <div data-setting-id={`omp:${RESTRICTED_FOLDERS_KEY}`}>
            <RestrictedFoldersSection
              entry={byKey.get(RESTRICTED_FOLDERS_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </div>
          <div data-setting-id={`omp:${TOOL_INTERCEPTOR_ENABLED_KEY}`}>
            <ToolInterceptorSection
              enabledEntry={byKey.get(TOOL_INTERCEPTOR_ENABLED_KEY)}
              rulesEntry={byKey.get(TOOL_INTERCEPTOR_RULES_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
              retry={ctx.retry}
            />
          </div>
          <OmpSettingGroupBlocks
            titles={["Git"]}
            byKey={byKey}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
          <div data-setting-id={`omp:${AUTH_ENCRYPT_KEY}`}>
            <AuthEncryptSection
              entry={byKey.get(AUTH_ENCRYPT_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
              retry={ctx.retry}
            />
          </div>
        </div>
      )}

      {showMcp && (
        <div
          data-setting-id="global-mcp"
          className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}
        >
          <McpPreferencesSection scope="global" project={null} instanceId={null} />
        </div>
      )}

      {showRuntime && (
        <div className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}>
          {ompReady && (
            <OmpSettingGroupBlocks
              titles={["Tools", "MCP daemon", "Python", "Language server"]}
              byKey={byKey}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          )}
          {ompReady && (
            <div data-setting-id={`omp:${TOOL_TEXT_TOOL_CALL_MODELS_KEY}`}>
              <TextToolCallModelsSection
                entry={byKey.get(TOOL_TEXT_TOOL_CALL_MODELS_KEY)}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
            </div>
          )}
          {ompReady && (
            <div data-setting-id={`omp:${TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY}`}>
              <AgentSpotlightSection
                entry={byKey.get(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY)}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
            </div>
          )}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <p className="text-xs text-ink-faint">
              MCP servers resolve per project from native and translated tool configs; the global list applies to every project.
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                disabled={!mcpReady}
                title={mcpReady ? undefined : "Focus a session tab first — the viewer pins to it"}
                onClick={() => {
                  if (tab === undefined || scopeCwd === undefined) return;
                  closeSettings();
                  openCapabilitiesViewer(scopeCwd, tab.tabId, "mcp");
                }}
              >
                Session capabilities
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  closeSettings();
                  openCapabilitiesViewer(null, undefined, "mcp");
                }}
              >
                Global MCP servers…
              </Button>
            </div>
          </div>
        </div>
      )}

      {showHostAccess && (
        <section
          className={
            ctx.subTab === "all" ? "mt-2 border-t border-line-soft px-4 pt-3" : "px-4 pt-3"
          }
        >
          {ctx.subTab === "all" && <Label>Host access</Label>}
          <div className="divide-y divide-line-soft">
            <Row
              settingId="render-ui-agent-access"
              title="OpenUI cards"
              hint="Registers omp-ui_render_ui and proactive OpenUI guidance so agents can render interactive cards, charts, tables, and follow-ups in the transcript. Applies to sessions started or resumed afterwards."
            >
              <Switch
                on={state?.renderUiAgentAccess !== false}
                onChange={(next) => void setRenderUiAgentAccess(next)}
                label="OpenUI cards"
              />
            </Row>
            <Row
              settingId="render-html-agent-access"
              title="HTML artifacts"
              hint="Registers omp-ui_render_html for custom HTML/Canvas/SVG visuals and persistent Artifacts. Applies to sessions started or resumed afterwards."
            >
              <Switch
                on={state?.renderHtmlAgentAccess !== false}
                onChange={(next) => void setRenderHtmlAgentAccess(next)}
                label="HTML artifacts"
              />
            </Row>
            <Row
              settingId="session-tools-agent-access"
              title="Session tools"
              hint="Registers omp-ui_session_* so sessions can start and manage child sessions locally or on eligible fleet hosts; dispatched, swarm worker, webhook, MCP, and routine sessions never receive them. Applies to sessions started or resumed afterwards."
            >
              <Switch
                on={state?.sessionToolsAgentAccess === true}
                onChange={(next) => void setSessionToolsAgentAccess(next)}
                label="Session tools"
              />
            </Row>
            <Row
              settingId="project-tools-agent-access"
              title="Project tools"
              hint="Registers omp-ui_project_list and omp-ui_project_add so sessions can inspect registered projects or request adding/cloning a project through a confirmation card; dispatched, swarm worker, webhook, MCP, and routine sessions never receive them. Applies to sessions started or resumed afterwards."
            >
              <Switch
                on={state?.projectToolsAgentAccess === true}
                onChange={(next) => void setProjectToolsAgentAccess(next)}
                label="Project tools"
              />
            </Row>
            <Row
              settingId="device-agent-access"
              title="Agents can use devices"
              hint="Lets sessions drive the tab's bound Android emulator through omp-ui_device (screenshots, taps, text entry, app launch). Applies to sessions started or resumed afterwards."
            >
              <Switch
                on={state?.deviceAgentAccess === true}
                onChange={(next) => void setDeviceAgentAccess(next)}
                label="Agents can use devices"
              />
            </Row>
            <Row
              settingId="theme-agent-access"
              title="Agents can change themes"
              hint="Registers omp-ui_theme_save, _list, and _set on sessions started or resumed afterwards so agents can author or switch your app theme."
            >
              <Switch
                on={state?.themeAgentAccess === true}
                onChange={(next) => void setThemeAgentAccess(next)}
                label="Agents can change themes"
              />
            </Row>
            <Row
              settingId="issue-agent-access"
              title="Agents can draft issues"
              hint="Registers omp-ui_issue_draft and omp-ui_issue_file on sessions started or resumed afterwards."
            >
              <Switch
                on={state?.issueAgentAccess === true}
                onChange={(next) => void setIssueAgentAccess(next)}
                label="Agents can draft issues"
              />
            </Row>
            <Row
              settingId="secret-agent-access"
              title="Agents can request session secrets"
              hint="Gives interactive native sessions started or resumed after this change omp-ui_secret_exec and omp-ui_secret_http. Secrets are entered on an omp-ui card, stay out of the model and transcript, live in memory only for that session until settled or revoked, and are never persisted or shared across sessions."
            >
              <Switch
                on={state?.secretAgentAccess === true}
                onChange={(next) => void setSecretAgentAccess(next)}
                label="Agents can request session secrets"
              />
            </Row>
            <Row
              settingId="editor-allow-outside-project"
              title="Allow Editor pane outside project root"
              hint="Off by default: the Editor pane stays confined to each session's project or git repository. When on, files outside the project open read-only on this computer and can be unlocked for editing with the pencil button. Writes into .git and omp/omp-ui data folders remain blocked, and remote clients stay confined."
            >
              <Switch
                on={state?.editorAllowOutsideProject === true}
                disabled={!IS_ELECTRON}
                onChange={(next) => void setEditorAllowOutsideProject(next)}
                label="Allow Editor pane outside project root"
              />
            </Row>
          </div>
        </section>
      )}
    </div>
  );
}

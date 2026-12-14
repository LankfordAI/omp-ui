import { useState } from "react";
import {
  HOST_TOOL_GROUPS,
  resolveHostToolPreferenceState,
  type HostToolGroup,
  type HostToolPreference,
} from "@omp-ui/core/host-tool-preferences";
import type { ProjectRecord } from "@omp-ui/core/types";
import { displayMessage } from "../../backend";
import { findInstance, useStore } from "../../store";
import { ChoiceCapsule } from "../ui";
import { CHAT_SCOPE_CWD } from "./catalog";
import { Row } from "./rows";

interface HostToolGroupMeta {
  group: HostToolGroup;
  title: string;
  hint: string;
}

const GROUP_META: readonly HostToolGroupMeta[] = [
  {
    group: "renderUi",
    title: "OpenUI cards",
    hint: "Registers omp-ui_render_ui and proactive OpenUI guidance.",
  },
  {
    group: "renderHtml",
    title: "HTML artifacts",
    hint: "Registers omp-ui_render_html for custom HTML/Canvas/SVG visuals and persistent Artifacts.",
  },
  {
    group: "sessionTools",
    title: "Session tools",
    hint: "Registers omp-ui_session_* for starting and managing child sessions locally or on eligible fleet hosts.",
  },
  {
    group: "projectTools",
    title: "Project tools",
    hint: "Registers omp-ui_project_list and omp-ui_project_add for inspecting or requesting project registration/cloning.",
  },
];

const CHOICE_OPTIONS: { value: HostToolPreference; label: string }[] = [
  { value: "enabled", label: "On" },
  { value: "inherit", label: "Inherit" },
  { value: "disabled", label: "Off" },
];

function globalValueFor(
  group: HostToolGroup,
  source: {
    renderUiAgentAccess?: boolean;
    renderHtmlAgentAccess?: boolean;
    sessionToolsAgentAccess?: boolean;
    projectToolsAgentAccess?: boolean;
  } | null | undefined,
): boolean | null {
  if (!source) return null;
  const raw =
    group === "renderUi"
      ? source.renderUiAgentAccess
      : group === "renderHtml"
        ? source.renderHtmlAgentAccess
        : group === "sessionTools"
          ? source.sessionToolsAgentAccess
          : source.projectToolsAgentAccess;
  return typeof raw === "boolean" ? raw : null;
}

function statusLine(
  choice: HostToolPreference,
  globalEnabled: boolean | null,
  isRemote: boolean,
): string {
  const globalWord = globalEnabled === null ? null : globalEnabled ? "On" : "Off";
  if (choice === "inherit") {
    if (globalWord === null) {
      return isRemote ? "Inherits remote host default" : "Inherits Global";
    }
    return isRemote ? `Inherits remote host (${globalWord})` : `Inherits Global (${globalWord})`;
  }
  if (globalWord === null) {
    return isRemote ? "Overrides remote host default" : "Overrides Global";
  }
  return isRemote ? `Overrides remote host (${globalWord})` : `Overrides Global (${globalWord})`;
}

export function HostToolsOverrideSection({
  project,
  instanceId,
}: {
  project: ProjectRecord;
  instanceId: string | null;
}) {
  const state = useStore((s) => s.state);
  const setProjectHostToolOverride = useStore((s) => s.setProjectHostToolOverride);
  const setChatHostToolOverride = useStore((s) => s.setChatHostToolOverride);
  const [pendingGroup, setPendingGroup] = useState<HostToolGroup | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isChat = project.path === CHAT_SCOPE_CWD && instanceId === null;
  const isRemote = instanceId !== null;
  const overrides = isChat ? state?.chatHostToolOverrides : project.hostToolOverrides;
  const globalSource = isRemote ? findInstance(state, instanceId) : state;

  const commit = async (group: HostToolGroup, pref: HostToolPreference): Promise<void> => {
    setActionError(null);
    setPendingGroup(group);
    try {
      if (isChat) {
        await setChatHostToolOverride(group, pref);
      } else {
        await setProjectHostToolOverride(project.path, group, pref, instanceId);
      }
    } catch (err) {
      setActionError(displayMessage(err));
    } finally {
      setPendingGroup((cur) => (cur === group ? null : cur));
    }
  };

  return (
    <div className="px-4 pt-2">
      {actionError !== null && (
        <div
          role="alert"
          className="mb-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {actionError}
        </div>
      )}
      <div className="divide-y divide-line-soft">
        {HOST_TOOL_GROUPS.map((group) => {
          const meta = GROUP_META.find((m) => m.group === group)!;
          const globalEnabled = globalValueFor(group, globalSource);
          const resolved = resolveHostToolPreferenceState(group, globalEnabled, overrides);
          const sub = statusLine(resolved.choice, resolved.globalEnabled, isRemote);
          return (
            <Row
              key={group}
              settingId={`host-tool-override-${group}`}
              title={meta.title}
              hint={`${meta.hint} ${sub}.`}
            >
              <ChoiceCapsule<HostToolPreference>
                label={meta.title}
                value={resolved.choice}
                disabled={pendingGroup === group}
                options={CHOICE_OPTIONS}
                onChange={(next) => void commit(group, next)}
              />
            </Row>
          );
        })}
      </div>
      <p className="pt-2 text-xs text-ink-faint">
        Changes apply to sessions started or resumed afterwards. Dispatched, swarm worker, webhook, MCP, and routine sessions never receive session or project tools regardless of overrides.
      </p>
    </div>
  );
}

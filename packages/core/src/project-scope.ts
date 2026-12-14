import { DISPATCH_GUIDE_URI } from "./guides";

/**
 * Project scope guidance (#1226, #1227, ADR-0098, ADR-0108): pure text
 * composition for the `projectScope` section of the standing guidance bridge.
 * Tells a project session to make repository changes only inside its own
 * checkout (a chat: in no repository), where other repositories' work goes
 * instead (a dispatched session, the dispatching session, or the user), and
 * how to treat files outside every repository. Guidance, not enforcement.
 */

export const PROJECT_SCOPE_TEXT_MAX = 4_000;

/**
 * - `dispatch`: the session may dispatch other repositories' work (session tools granted, not private).
 * - `report-to-parent`: an agent-dispatched session; it reports other repositories' needs back.
 * - `report-to-user`: a private session with the session tools; it never hands its context to a dispatched session.
 * - `no-dispatch`: a session without the session tools (setting off, or started by an external sender).
 */
export type ProjectScopeRole = "dispatch" | "report-to-parent" | "report-to-user" | "no-dispatch";

/** Absolute paths named in the outside-files paragraph. */
export interface ProjectScopeFences {
  /** getOmpAgentDir() */
  agentDir: string;
  /** path.dirname(registryFile) */
  userData: string;
  sessionsRoot: string;
  archiveRoot: string;
}

export interface ProjectScopeInput {
  kind: "project" | "chat";
  /** Ignored for a chat. */
  projectName: string;
  projectCwd: string;
  /** record.worktree?.path ?? record.projectCwd */
  checkoutPath: string;
  role: ProjectScopeRole;
  /** Whether `omp-ui_project_list` and `omp-ui_project_add` are registered for this session (#1740). Defaults to `role === "dispatch"`. */
  projectTools?: boolean;
  fences: ProjectScopeFences;
}

export interface ProjectScopeGuideInput extends ProjectScopeInput {
  /** Live Plan-mode state at guide read time (#1656). */
  planMode: boolean;
}

const LOCATION_FALLBACK =
  "This session belongs to one omp-ui project; its working directory is that project's checkout.";

function standingRolePointer(role: ProjectScopeRole, projectTools: boolean): string {
  switch (role) {
    case "dispatch":
      return projectTools
        ? `When work needs changes in another repository, do not edit it directly — dispatch via omp-ui_session_dispatch (or register/clone via omp-ui_project_add). Before changing another repository, adding a project, or editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`
        : `When work needs changes in another repository, do not edit it directly — dispatch via omp-ui_session_dispatch. Before changing another repository or editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`;
    case "report-to-parent":
      return `Another session dispatched this one to change this project only: do not edit other repositories or dispatch sessions. Before reporting cross-repository needs or editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`;
    case "report-to-user":
      return `This is a private session: do not edit other repositories, dispatch sessions, or add projects; tell the user what another repository needs instead. Before editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`;
    case "no-dispatch":
      return projectTools
        ? `This session cannot dispatch work to other sessions: do not edit other repositories; tell the user what another repository needs instead (you may inspect registered projects via omp-ui_project_list or request registering/cloning one via omp-ui_project_add). Before adding a project or editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`
        : `This session cannot dispatch work to other sessions: do not edit other repositories; tell the user what another repository needs instead. Before editing files outside your checkout, read ${DISPATCH_GUIDE_URI} first.`;
  }
}

function roleText(role: ProjectScopeRole, projectTools: boolean): string {
  switch (role) {
    case "dispatch":
      if (projectTools) {
        return [
          "When the work also needs changes in another repository, do not edit that repository from this session. Dispatch the change instead: call omp-ui_project_list to find the other project's absolute path on this computer (or its repository key), then call omp-ui_session_dispatch once per repository with that project, a short title, and a self-contained prompt that states exactly what to change there and why. The dispatched session cannot see this conversation. Leave machines out unless the user names a machine.",
          "Read each dispatch result. When it reports a started session, finish your own part and end your turn: omp-ui posts a Fleet result into this session when that session finishes its first run, so do not poll. When it reports a failure, tell the user the dispatch failed and what the other repository still needs. When the outcome is unknown, tell the user and do not dispatch the same work again.",
          "While this session is in Plan mode, do not dispatch implementation work and do not add projects: describe the other repository's change in your plan instead. Dispatch only when the user asks for planning in another repository, and then pass planMode true with a prompt that asks for a plan.",
          "If the other repository or project folder is not a registered omp-ui project, ask omp-ui to add it with omp-ui_project_add: verb register with the folder's absolute path (git repository or plain directory) when it is already on disk, or verb clone with its https or SSH URL when it is not. Never clone it with your own shell: omp-ui asks the user to approve every request and, for a clone, where to save it. omp-ui_project_list lists every project registered on this computer (marking any whose model provider is not ready — do not re-register an already-listed project just because its provider is unready). When a request is accepted, dispatch to the path it returns. When it is refused, tell the user what that project needs and do not add it another way.",
          "If omp-ui_session_dispatch or omp-ui_project_add is not available in this session, tell the user what needs to change in the other repository and do not edit it from this session.",
        ].join("\n\n");
      }
      return [
        "When the work also needs changes in another repository, do not edit that repository from this session. Dispatch the change instead: call omp-ui_session_dispatch once per repository with that project's absolute path on this computer (or its repository key), a short title, and a self-contained prompt that states exactly what to change there and why. The dispatched session cannot see this conversation. Leave machines out unless the user names a machine.",
        "Read each dispatch result. When it reports a started session, finish your own part and end your turn: omp-ui posts a Fleet result into this session when that session finishes its first run, so do not poll. When it reports a failure, tell the user the dispatch failed and what the other repository still needs. When the outcome is unknown, tell the user and do not dispatch the same work again.",
        "While this session is in Plan mode, do not dispatch implementation work: describe the other repository's change in your plan instead. Dispatch only when the user asks for planning in another repository, and then pass planMode true with a prompt that asks for a plan.",
        "If the other repository or project folder is not registered in omp-ui, tell the user what that repository needs and do not clone it with your own shell or edit it from this session.",
      ].join("\n\n");
    case "report-to-parent":
      return "Another session dispatched this one to change this project only. If the work also needs changes in another repository, do not edit that repository and do not try to dispatch it. Finish the work in this project, then begin your final reply with the other repository's name and the exact change it needs, in a few lines, before anything else: omp-ui forwards only the first 2,000 characters of that reply to the session that dispatched you, and only after your first run. If you find the need in a later turn, tell the user instead.";
    case "report-to-user":
      return "This is a private session, so do not dispatch work to other sessions, do not add projects, and do not edit other repositories. When the work also needs changes in another repository, finish your own part and tell the user what the other repository needs.";
    case "no-dispatch":
      if (projectTools) {
        return [
          "This session cannot dispatch work to other sessions. When the work also needs changes in another repository, do not edit that repository: finish your own part and tell the user what the other repository needs.",
          "You may inspect registered projects with omp-ui_project_list, or ask omp-ui to add a project with omp-ui_project_add (verb register with an absolute folder path on disk, or verb clone with an https or SSH URL). Never clone a repository with your own shell: omp-ui asks the user to approve every request and, for a clone, where to save it. While this session is in Plan mode, do not add projects.",
        ].join("\n\n");
      }
      return "This session cannot dispatch work to other sessions. When the work also needs changes in another repository, do not edit that repository: finish your own part and tell the user what the other repository needs.";
  }
}

function opening(location: string): string {
  return `omp-ui project scope. ${location} Make repository changes only inside that checkout (reading other repositories, local:// artifacts, and omp-ui vault tools are allowed).`;
}

const CHAT_OPENING =
  "omp-ui project scope. This session is a chat: it belongs to no project, and its working directory is a scratch folder. Do not edit any repository from this chat (reading repositories, local:// artifacts, and omp-ui vault tools are allowed).";
interface FenceNames {
  agent: string;
  data: string;
  sessions: string;
}

function namedFences(f: ProjectScopeFences): FenceNames {
  return {
    agent: `omp's agent folder ${f.agentDir}`,
    data: `omp-ui's data folder ${f.userData}`,
    sessions: `omp's session folders ${f.sessionsRoot} and ${f.archiveRoot}`,
  };
}

const GENERIC_FENCES: FenceNames = {
  agent: "omp's agent folder (~/.omp/agent unless PI_CODING_AGENT_DIR moves it)",
  data: "omp-ui's data folder",
  sessions: "omp's session and archive folders",
};

/**
 * Files outside every repository. A dispatched child (`child`) cannot ask its
 * user, so it changes only what its dispatch prompt names and reports the rest.
 */
function outsideFiles(names: FenceNames, child: boolean): string {
  return [
    "Files outside your checkout that belong to no repository or project: judge a path by where it resolves after symlinks, so a dotfile linked into a git repository counts as that repository, and a folder omp-ui lists as a project counts as a project even without git.",
    child
      ? "Change other files, such as shell startup files, ~/.config, or /etc, only when the prompt that dispatched you names them; otherwise report the need instead."
      : "Change other files, such as shell startup files, ~/.config, or /etc, only when the user's request names them or clearly needs them; otherwise ask first.",
    child
      ? `Do not change ${names.agent} (extensions, hooks, tools, mcp.json, config, skills): it runs in every session, so report the need instead.`
      : `Ask before changing anything in ${names.agent} (extensions, hooks, tools, mcp.json, config, skills): it runs in every session.`,
    `Never edit ${names.data}, ${names.sessions}, or omp's auth and history databases, apart from this session's own checkout and artifacts; vault notes go through the omp-ui vault tools.`,
    "Change root-owned files only with sudo -n, and when it fails give the user the command instead.",
    child
      ? "Near the start of your final reply, list every such change and every reported need by path and what changed, without secret values."
      : "In your final reply, list every such change by path and what changed, without secret values.",
    "In Plan mode, put these changes in the plan instead of making them.",
  ].join(" ");
}

function standingHardFence(names: FenceNames, child: boolean): string {
  return `Never edit ${names.data}, ${names.sessions}, or omp's auth/history databases; ${child ? "do not change" : "ask before changing"} ${names.agent}.`;
}

/**
 * Compact standing guidance pointer (#1656). Never exceeds PROJECT_SCOPE_TEXT_MAX.
 * Three tiers, first that fits wins: full location + named fences,
 * LOCATION_FALLBACK + named fences, LOCATION_FALLBACK + generic fences.
 */
export function projectScopeGuidance(input: ProjectScopeInput): string {
  const projectTools = input.projectTools ?? input.role === "dispatch";
  const role = standingRolePointer(input.role, projectTools);
  const child = input.role === "report-to-parent";
  const compose = (head: string, names: FenceNames): string =>
    `${head}\n${role}\n${standingHardFence(names, child)}`;
  const named = namedFences(input.fences);
  let fullHead: string;
  let fallbackHead: string;
  if (input.kind === "chat") {
    fullHead = fallbackHead = CHAT_OPENING;
  } else {
    const checkout = input.checkoutPath === input.projectCwd ? "" : `, working in the checkout ${input.checkoutPath}`;
    fullHead = opening(`This session belongs to the project "${input.projectName}" at ${input.projectCwd}${checkout}.`);
    fallbackHead = opening(LOCATION_FALLBACK);
  }
  for (const candidate of [compose(fullHead, named), compose(fallbackHead, named)]) {
    if (candidate.length <= PROJECT_SCOPE_TEXT_MAX) return candidate;
  }
  return compose(fallbackHead, GENERIC_FENCES);
}

/**
 * Full session-aware Markdown guide served on demand at `omp-ui://guide/dispatch` (#1656).
 */
export function projectScopeGuide(input: ProjectScopeGuideInput): string {
  const projectTools = input.projectTools ?? input.role === "dispatch";
  const child = input.role === "report-to-parent";
  const locationLine =
    input.kind === "chat"
      ? `- **Session:** Chat (no project; working directory is a scratch folder)`
      : input.checkoutPath === input.projectCwd
        ? `- **Project:** "${input.projectName}" at \`${input.projectCwd}\``
        : `- **Project:** "${input.projectName}" at \`${input.projectCwd}\` (checkout: \`${input.checkoutPath}\`)`;
  const modeLine = `- **Current mode:** ${input.planMode ? "Plan mode" : "Build mode"}`;
  const roleLine = `- **Role:** \`${input.role}\``;
  return [
    "# omp-ui Cross-Repository & Outside-Checkout Guide",
    "",
    locationLine,
    roleLine,
    modeLine,
    "",
    "## Other repositories",
    "",
    roleText(input.role, projectTools),
    "",
    "## Files outside your checkout",
    "",
    outsideFiles(namedFences(input.fences), child),
  ].join("\n");
}

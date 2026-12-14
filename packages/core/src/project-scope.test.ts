import { describe, expect, it } from "vitest";
import { DISPATCH_GUIDE_URI } from "./guides";
import {
  PROJECT_SCOPE_TEXT_MAX,
  projectScopeGuidance,
  projectScopeGuide,
  type ProjectScopeInput,
  type ProjectScopeRole,
} from "./project-scope";

const fences = {
  agentDir: "/home/u/.omp/agent",
  userData: "/home/u/.config/@omp-ui/desktop",
  sessionsRoot: "/home/u/.omp/agent/sessions",
  archiveRoot: "/home/u/.omp/agent/sessions-archive",
};
const base: Omit<ProjectScopeInput, "role"> = {
  kind: "project",
  projectName: "scope-a",
  projectCwd: "/repos/scope-a",
  checkoutPath: "/repos/scope-a",
  fences,
};
const guidance = (role: ProjectScopeRole, over: Partial<ProjectScopeInput> = {}): string =>
  projectScopeGuidance({ ...base, ...over, role });

const ROLES: ProjectScopeRole[] = ["dispatch", "report-to-parent", "report-to-user", "no-dispatch"];
const STANDING_ROLE_MARK: Record<ProjectScopeRole, string> = {
  dispatch: "omp-ui_session_dispatch",
  "report-to-parent": "Another session dispatched this one to change this project only",
  "report-to-user": "This is a private session",
  "no-dispatch": "This session cannot dispatch work to other sessions",
};

describe("projectScopeGuidance (#1226, #1227, #1655, #1656)", () => {
  it("dispatch pointer is compact, names the project, hard fences, and omp-ui://guide/dispatch", () => {
    const text = guidance("dispatch");
    expect(text.length).toBeLessThan(800);
    expect(text).toContain('the project "scope-a" at /repos/scope-a.');
    expect(text).not.toContain("replaces any earlier");
    expect(text).toContain("omp-ui_session_dispatch");
    expect(text).toContain("omp-ui_project_add");
    expect(text).not.toContain("omp-ui_fleet_");
    expect(text).toContain(DISPATCH_GUIDE_URI);
    expect(text).toContain(`ask before changing omp's agent folder ${fences.agentDir}`);
    expect(text).not.toContain("working in the checkout");
  });

  it("report-to-parent pointer names no fleet/dispatch tool and uses child hard-fence wording", () => {
    const text = guidance("report-to-parent");
    expect(text).not.toMatch(/omp-ui_fleet_|omp-ui_session_dispatch/);
    expect(text).toContain(DISPATCH_GUIDE_URI);
    expect(text).toContain(`do not change omp's agent folder ${fences.agentDir}`);
    expect(text).not.toContain("ask before changing");
  });

  it("report-to-user and no-dispatch pointers name no dispatch tool and point to the guide", () => {
    for (const role of ["report-to-user", "no-dispatch"] as const) {
      const text = guidance(role);
      expect(text).not.toMatch(/omp-ui_fleet_|omp-ui_session_dispatch/);
      expect(text).toContain("tell the user what another repository needs");
      expect(text).toContain(DISPATCH_GUIDE_URI);
    }
  });

  it("a chat opens with the chat text and never names a project", () => {
    const text = guidance("dispatch", { kind: "chat", projectName: "ignored", projectCwd: "/chats/c1", checkoutPath: "/chats/c1" });
    expect(text).toContain("belongs to no project");
    expect(text).not.toContain("replaces any earlier");
    expect(text).not.toContain("ignored");
    expect(text).toContain("omp-ui_session_dispatch");
    expect(text).toContain(DISPATCH_GUIDE_URI);
  });

  it("a realistic worktree location uses tier 1: the checkout path and the real fences", () => {
    const text = guidance("dispatch", {
      projectName: "omp-ui",
      projectCwd: "/home/alankford/Documents/GitHub/omp-ui",
      checkoutPath: "/home/alankford/.config/@omp-ui/desktop/worktrees/omp-ui--884e5253/omp-ui-main-2c1ec7d1",
    });
    expect(text.length).toBeLessThanOrEqual(PROJECT_SCOPE_TEXT_MAX);
    expect(text).toContain("working in the checkout /home/alankford/.config/@omp-ui/desktop/worktrees/omp-ui--884e5253/omp-ui-main-2c1ec7d1.");
    expect(text).toContain(fences.agentDir);
    expect(text).toContain(fences.sessionsRoot);
  });

  it.each(ROLES.flatMap((role) => [["project", role], ["chat", role]] as const))(
    "stays within the cap with 5,000-character paths and fences: %s %s",
    (kind, role) => {
      const long = "/" + "x".repeat(5_000);
      const text = guidance(role, {
        kind,
        projectCwd: long,
        checkoutPath: long,
        fences: { agentDir: long, userData: long, sessionsRoot: long, archiveRoot: long },
      });
      expect(text.length).toBeLessThanOrEqual(PROJECT_SCOPE_TEXT_MAX);
      expect(text).not.toContain(long);
      expect(text).toContain(STANDING_ROLE_MARK[role]);
      expect(text).toContain("~/.omp/agent unless PI_CODING_AGENT_DIR moves it");
    },
  );

  it("a long location alone falls back to the generic location but keeps the named fences", () => {
    const long = "/" + "x".repeat(5_000);
    const text = guidance("dispatch", { projectCwd: long, checkoutPath: long });
    expect(text).toContain("This session belongs to one omp-ui project; its working directory is that project's checkout.");
    expect(text).toContain(fences.agentDir);
  });
});

describe("projectScopeGuide (#1656)", () => {
  it("dispatch guide includes full dispatch/project_add workflow, live mode, and full fences", () => {
    const plan = projectScopeGuide({ ...base, role: "dispatch", planMode: true });
    expect(plan).toContain("# omp-ui Cross-Repository & Outside-Checkout Guide");
    expect(plan).toContain("- **Current mode:** Plan mode");
    expect(plan).toContain("omp-ui_project_list");
    expect(plan).toContain("omp-ui_session_dispatch");
    expect(plan).toContain("omp-ui_project_add");
    expect(plan).toContain("planMode true");
    expect(plan).toContain(`Ask before changing anything in omp's agent folder ${fences.agentDir}`);

    const build = projectScopeGuide({ ...base, role: "dispatch", planMode: false });
    expect(build).toContain("- **Current mode:** Build mode");
  });

  it("report-to-parent guide includes 2,000-character forwarding limit and child outside-files rules", () => {
    const text = projectScopeGuide({ ...base, role: "report-to-parent", planMode: false });
    expect(text).not.toMatch(/omp-ui_fleet_|omp-ui_session_dispatch/);
    expect(text).toContain("first 2,000 characters");
    expect(text).toContain("the prompt that dispatched you names them");
    expect(text).toContain(`Do not change omp's agent folder ${fences.agentDir} (extensions`);
  });

  it("report-to-user and no-dispatch guides omit dispatch tools and report chat location", () => {
    for (const role of ["report-to-user", "no-dispatch"] as const) {
      const text = projectScopeGuide({ ...base, kind: "chat", role, planMode: false });
      expect(text).toContain("- **Session:** Chat");
      expect(text).not.toMatch(/omp-ui_fleet_|omp-ui_session_dispatch/);
      expect(text).toContain("tell the user what the other repository needs");
    }
  });

  it("composes standing pointer and guide across all 4 (role, projectTools) pairs with zero leaked tool names (#1740)", () => {
    const dispatchWithProjects = projectScopeGuidance({ ...base, role: "dispatch", projectTools: true });
    expect(dispatchWithProjects).toContain("omp-ui_session_dispatch");
    expect(dispatchWithProjects).toContain("omp-ui_project_add");
    const dispatchGuideWithProjects = projectScopeGuide({ ...base, role: "dispatch", projectTools: true, planMode: false });
    expect(dispatchGuideWithProjects).toContain("omp-ui_session_dispatch");
    expect(dispatchGuideWithProjects).toContain("omp-ui_project_list");
    expect(dispatchGuideWithProjects).toContain("omp-ui_project_add");

    const dispatchNoProjects = projectScopeGuidance({ ...base, role: "dispatch", projectTools: false });
    expect(dispatchNoProjects).toContain("omp-ui_session_dispatch");
    expect(dispatchNoProjects).not.toContain("omp-ui_project_");
    const dispatchGuideNoProjects = projectScopeGuide({ ...base, role: "dispatch", projectTools: false, planMode: false });
    expect(dispatchGuideNoProjects).toContain("omp-ui_session_dispatch");
    expect(dispatchGuideNoProjects).not.toContain("omp-ui_project_");

    const noDispatchWithProjects = projectScopeGuidance({ ...base, role: "no-dispatch", projectTools: true });
    expect(noDispatchWithProjects).not.toContain("omp-ui_session_dispatch");
    expect(noDispatchWithProjects).toContain("omp-ui_project_list");
    expect(noDispatchWithProjects).toContain("omp-ui_project_add");
    const noDispatchGuideWithProjects = projectScopeGuide({ ...base, role: "no-dispatch", projectTools: true, planMode: false });
    expect(noDispatchGuideWithProjects).not.toContain("omp-ui_session_dispatch");
    expect(noDispatchGuideWithProjects).toContain("omp-ui_project_list");
    expect(noDispatchGuideWithProjects).toContain("omp-ui_project_add");

    const noDispatchNoProjects = projectScopeGuidance({ ...base, role: "no-dispatch", projectTools: false });
    expect(noDispatchNoProjects).not.toContain("omp-ui_session_");
    expect(noDispatchNoProjects).not.toContain("omp-ui_project_");
    const noDispatchGuideNoProjects = projectScopeGuide({ ...base, role: "no-dispatch", projectTools: false, planMode: false });
    expect(noDispatchGuideNoProjects).not.toContain("omp-ui_session_");
    expect(noDispatchGuideNoProjects).not.toContain("omp-ui_project_");
  });
});

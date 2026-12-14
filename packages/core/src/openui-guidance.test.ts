import { describe, expect, it } from "vitest";
import {
  OPENUI_GUIDANCE_TEXT_MAX,
  openUiGuidance,
  shouldArmOpenUiGuidance,
  type OpenUiGuidanceEligibility,
} from "./openui-guidance";

describe("openUiGuidance (#1597, #1655, #1656)", () => {
  it.each(["chat", "project"] as const)("stays compact (< 600 chars) and includes shared rules: %s", (kind) => {
    const text = openUiGuidance(kind);
    expect(text.length).toBeLessThanOrEqual(OPENUI_GUIDANCE_TEXT_MAX);
    expect(text.length).toBeLessThan(600);
    expect(text).toMatch(/^omp-ui OpenUI guidance\. /);
    expect(text).not.toContain("replaces any earlier");
    expect(text).toContain("omp-ui://openui/spec");
    expect(text).toContain("do not repeat card contents in prose");
    expect(text).toContain("omp-ui_render_html");
    expect(text).toContain("plan-file rules");
    // The explicit-request fence is relaxed (#1744, ADR-0106 amendment).
    expect(text).not.toContain("explicit");
  });

  it("omits omp-ui_render_html when renderHtml is false (#1740)", () => {
    const text = openUiGuidance("project", { renderHtml: false });
    expect(text).not.toContain("omp-ui_render_html");
    expect(text).toContain("omp-ui://openui/spec");
    expect(text).toContain("plan-file rules");
  });

  it("calibrates Chat vs. Project posture distinctly", () => {
    const chat = openUiGuidance("chat");
    const project = openUiGuidance("project");
    expect(chat).toContain("Prefer omp-ui_render_ui by default");
    expect(chat).toContain("@ToAssistant");
    expect(project).toContain("Reach for omp-ui_render_ui proactively");
    expect(project).toContain("code edits, diffs, file-and-line answers, and diagnostics");
    expect(chat).not.toBe(project);
  });
});

describe("shouldArmOpenUiGuidance (#1597)", () => {
  const cases: ReadonlyArray<[string, OpenUiGuidanceEligibility, boolean]> = [
    ["human chat session", { renderUi: true, chat: true, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["human chat session with renderUi off", { renderUi: false, chat: true, requestedByKind: null, routine: false, swarmMember: false }, false],
    ["human project session", { renderUi: true, chat: false, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["human project session with renderUi off", { renderUi: false, chat: false, requestedByKind: null, routine: false, swarmMember: false }, false],
    ["user-initiated fleet dispatch", { renderUi: true, chat: false, requestedByKind: "user", routine: false, swarmMember: false }, true],
    ["swarm coordinator", { renderUi: true, chat: false, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["agent-dispatched child", { renderUi: true, chat: false, requestedByKind: "agent", routine: false, swarmMember: false }, false],
    ["routine run via routine field", { renderUi: true, chat: false, requestedByKind: null, routine: true, swarmMember: false }, false],
    ["routine run via requestedByKind", { renderUi: true, chat: false, requestedByKind: "routine", routine: true, swarmMember: false }, false],
    ["webhook session", { renderUi: true, chat: false, requestedByKind: "webhook", routine: false, swarmMember: false }, false],
    ["mcp session", { renderUi: true, chat: false, requestedByKind: "mcp", routine: false, swarmMember: false }, false],
    ["non-coordinator swarm worker", { renderUi: true, chat: false, requestedByKind: null, routine: false, swarmMember: true }, false],
  ];

  it.each(cases)("%s -> %s", (_label, input, expected) => {
    expect(shouldArmOpenUiGuidance(input)).toBe(expected);
  });
});

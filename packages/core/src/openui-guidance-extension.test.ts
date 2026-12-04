import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  OPENUI_GUIDANCE_COMMAND,
  OPENUI_GUIDANCE_CUSTOM_TYPE,
  OPENUI_GUIDANCE_TEXT_MAX,
  openUiGuidance,
  openUiGuidanceArmMessage,
  openUiGuidanceExtensionPath,
  shouldArmOpenUiGuidance,
  writeOpenUiGuidanceExtension,
  type OpenUiGuidanceEligibility,
} from "./openui-guidance-extension";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-openui-guidance-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("openUiGuidance (#1597)", () => {
  it.each(["chat", "project"] as const)("stays well within OPENUI_GUIDANCE_TEXT_MAX and includes shared rules: %s", (kind) => {
    const text = openUiGuidance(kind);
    expect(text.length).toBeLessThanOrEqual(OPENUI_GUIDANCE_TEXT_MAX);
    expect(text).toContain("This replaces any earlier omp-ui OpenUI guidance message.");
    expect(text).toContain("omp-ui://openui/spec");
    expect(text).toContain("Do not repeat a card's contents in surrounding prose");
    expect(text).toContain("omp-ui_render_html");
    expect(text).toContain("plan-file instructions");
  });

  it("calibrates Chat vs. Project posture distinctly", () => {
    const chat = openUiGuidance("chat");
    const project = openUiGuidance("project");
    expect(chat).toContain("Prefer omp-ui_render_ui by default");
    expect(chat).toContain("@ToAssistant");
    expect(project).toContain("Reach for omp-ui_render_ui proactively");
    expect(project).toContain("code edits, diffs, file-and-line answers, and terminal diagnostics");
    expect(chat).not.toBe(project);
  });

  it("encodes the hidden slash-command arm payload", () => {
    const text = openUiGuidance("project");
    const msg = openUiGuidanceArmMessage(text);
    const prefix = `/${OPENUI_GUIDANCE_COMMAND} set `;
    expect(msg.startsWith(prefix)).toBe(true);
    expect(JSON.parse(msg.slice(prefix.length))).toEqual({ text });
  });
});

describe("shouldArmOpenUiGuidance (#1597)", () => {
  const cases: ReadonlyArray<[string, OpenUiGuidanceEligibility, boolean]> = [
    ["human chat session", { chat: true, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["human project session", { chat: false, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["user-initiated fleet dispatch", { chat: false, requestedByKind: "user", routine: false, swarmMember: false }, true],
    ["swarm coordinator", { chat: false, requestedByKind: null, routine: false, swarmMember: false }, true],
    ["agent-dispatched child", { chat: false, requestedByKind: "agent", routine: false, swarmMember: false }, false],
    ["routine run via routine field", { chat: false, requestedByKind: null, routine: true, swarmMember: false }, false],
    ["routine run via requestedByKind", { chat: false, requestedByKind: "routine", routine: true, swarmMember: false }, false],
    ["webhook session", { chat: false, requestedByKind: "webhook", routine: false, swarmMember: false }, false],
    ["mcp session", { chat: false, requestedByKind: "mcp", routine: false, swarmMember: false }, false],
    ["non-coordinator swarm worker", { chat: false, requestedByKind: null, routine: false, swarmMember: true }, false],
  ];

  it.each(cases)("%s -> %s", (_label, input, expected) => {
    expect(shouldArmOpenUiGuidance(input)).toBe(expected);
  });
});

describe("writeOpenUiGuidanceExtension (#1597)", () => {
  it("writes a content-deduped hidden-context extension inside the lineage dir", () => {
    const dir = tmp();
    const out = writeOpenUiGuidanceExtension(dir);
    expect(out).toBe(openUiGuidanceExtensionPath(dir));
    const src = fs.readFileSync(out, "utf8");
    expect(src).toContain(`"${OPENUI_GUIDANCE_COMMAND}"`);
    expect(src).toContain(`"${OPENUI_GUIDANCE_CUSTOM_TYPE}"`);
    expect(src).toContain(String(OPENUI_GUIDANCE_TEXT_MAX));
    expect(src).toContain("session_compact");
    expect(src).toContain("session_branch");
    expect(src).toContain("session_switch");
  });
});

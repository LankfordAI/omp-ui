import { describe, expect, it } from "vitest";
import { BUNDLED_KITS, BUNDLED_TEMPLATES, SPECIALIST_PRESETS } from "./template-catalog";
import {
  canonicalTemplateJson,
  defaultMarkForAgent,
  matchTemplate,
  parseAgentTemplate,
  parseLocalChecklist,
  renderTemplateTask,
} from "./templates";
import { templateDigest } from "./store-studio";

describe("agent templates & catalog", () => {
  it("validates every bundled template, kit reference, and specialist preset", () => {
    expect(BUNDLED_TEMPLATES.length).toBeGreaterThanOrEqual(18);
    const ids = new Set<string>();
    for (const tpl of BUNDLED_TEMPLATES) {
      expect(ids.has(tpl.id)).toBe(false);
      ids.add(tpl.id);
      const parsed = parseAgentTemplate(canonicalTemplateJson(tpl));
      expect(parsed.id).toBe(tpl.id);
      expect(templateDigest(parsed)).toMatch(/^[a-f0-9]{64}$/);
      // Verify example inputs render cleanly within 4096 bytes
      for (const job of parsed.jobs) {
        const exampleInputs = Object.fromEntries(job.inputs.map((f) => [f.key, f.example]));
        const rendered = renderTemplateTask(job, exampleInputs);
        expect(rendered.length).toBeGreaterThan(0);
        expect(Buffer.byteLength(rendered, "utf8")).toBeLessThanOrEqual(4096);
      }
    }
    for (const kit of BUNDLED_KITS) {
      for (const tid of kit.templateIds) expect(ids.has(tid)).toBe(true);
    }
    expect(SPECIALIST_PRESETS.length).toBe(10);
  });

  it("rejects unsafe schemas, undeclared interpolation, secrets, and HTML/script injection", () => {
    const base = structuredClone(BUNDLED_TEMPLATES[0]!);
    expect(() => parseAgentTemplate({ ...base, id: "Invalid_ID" })).toThrow();
    expect(() => parseAgentTemplate({ ...base, jobs: [{ ...base.jobs[0]!, task: "Run {{undeclared}}" }] })).toThrow();
    expect(() => parseAgentTemplate({ ...base, purpose: "<script>alert(1)</script>" })).toThrow(/prohibited/i);
    expect(() => parseAgentTemplate({ ...base, purpose: "ghp_123456789012345678901234567890123456" })).toThrow(/secret/i);
    expect(() => parseAgentTemplate({ ...base, jobs: [{ ...base.jobs[0]!, trigger: "clock", cron: undefined }] })).toThrow();
  });

  it("evaluates template readiness accurately against available models and resources", () => {
    const noConn = BUNDLED_TEMPLATES.find((t) => t.id === "promises-to-keep")!;
    const needsMcp = BUNDLED_TEMPLATES.find((t) => t.id === "price-watch")!;
    expect(matchTemplate(noConn, [], { hasModel: false })).toBe("needs-model");
    expect(matchTemplate(noConn, [], { hasModel: true })).toBe("ready");
    expect(matchTemplate(needsMcp, [], { hasModel: true })).toBe("needs-connection");
    expect(
      matchTemplate(needsMcp, [{ id: "1", label: "Feed", source: "mcp", fields: ["text"] }], { hasModel: true }),
    ).toBe("ready");
    const unknownCap = {
      ...noConn,
      jobs: [{ ...noConn.jobs[0]!, needs: ["unknown.adapter"] }],
    };
    expect(matchTemplate(unknownCap, [], { hasModel: true })).toBe("unsupported");
  });

  it("parses local checklists ignoring empty lines, Done:, and [x] prefixes case-insensitively", () => {
    const items = parseLocalChecklist(`
      Send report to Sam
      Done: book dentist
      done: pay rent
      [x] Renew domain
      - [X] Email Alex
      - [ ] Follow up with Priya
      * Review PR #42
    `);
    expect(items.map((i) => i.text)).toEqual([
      "Send report to Sam",
      "Follow up with Priya",
      "Review PR #42",
    ]);
  });

  it("derives deterministic geometric marks for named defaults and arbitrary UUIDs", () => {
    expect(defaultMarkForAgent("id-1", "Atlas")).toEqual({ mark: "apex", accent: "signal" });
    expect(defaultMarkForAgent("id-2", "Scout")).toEqual({ mark: "compass", accent: "cool" });
    expect(defaultMarkForAgent("id-3", "Sentinel")).toEqual({ mark: "shield", accent: "copper" });
    const a = defaultMarkForAgent("550e8400-e29b-41d4-a716-446655440000", "Custom");
    const b = defaultMarkForAgent("550e8400-e29b-41d4-a716-446655440000", "Custom");
    expect(a).toEqual(b);
  });
});

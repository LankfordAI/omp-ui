import { describe, expect, it } from "vitest";
import {
  extractStreamingOpenUi,
  OPENUI_MAX_BYTES,
  OPENUI_SPEC_RESOURCE_PATH,
  OPENUI_SPEC_URI,
  OPENUI_TITLE_MAX,
  OPENUI_TOOL_NAME,
  openUiResultText,
  openUiSpecDocument,
  parseOpenUiArgs,
  validateOpenUiProgram,
} from "./openui";

describe("openui-contract constants & parseOpenUiArgs", () => {
  it("exposes stable contract constants", () => {
    expect(OPENUI_TOOL_NAME).toBe("omp-ui_render_ui");
    expect(OPENUI_SPEC_URI).toBe("omp-ui://openui/spec");
    expect(OPENUI_SPEC_RESOURCE_PATH).toBe("openui/spec");
    expect(OPENUI_MAX_BYTES).toBe(128 * 1024);
    expect(OPENUI_TITLE_MAX).toBe(200);
  });

  it("accepts valid args with and without title and trims title", () => {
    const ui = 'root = Card([header])\nheader = CardHeader("Status", "Live")';
    expect(parseOpenUiArgs({ ui })).toEqual({ ok: true, args: { ui } });
    expect(parseOpenUiArgs({ title: undefined, ui })).toEqual({ ok: true, args: { ui } });
    expect(parseOpenUiArgs({ title: "  System Status  ", ui })).toEqual({
      ok: true,
      args: { title: "System Status", ui },
    });
  });

  it("rejects non-objects, arrays, and unknown keys", () => {
    expect(parseOpenUiArgs(null)).toMatchObject({ ok: false });
    expect(parseOpenUiArgs("root = Card([])")).toMatchObject({ ok: false });
    expect(parseOpenUiArgs(["root = Card([])"])).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ ui: "root = Card([])", extra: 1 })).toEqual({
      ok: false,
      reason: "Unknown field: extra",
    });
  });

  it("accepts omp top-level intent string i, omits it from parsed args, and rejects non-string i", () => {
    const ui = 'root = Card([CardHeader("Status")])';
    const parsed = parseOpenUiArgs({ i: "Rendering status card", title: "Status", ui });
    expect(parsed).toEqual({ ok: true, args: { title: "Status", ui } });
    expect(parsed.ok && "i" in parsed.args).toBe(false);
    expect(parseOpenUiArgs({ i: 123, ui })).toEqual({ ok: false, reason: "Unknown field: i" });
    expect(parseOpenUiArgs({ i: { text: "nested" }, ui })).toEqual({ ok: false, reason: "Unknown field: i" });
    expect(parseOpenUiArgs({ i: "Rendering status card", ui, extra: true })).toEqual({
      ok: false,
      reason: "Unknown field: extra",
    });
  });

  it("validates optional title length and non-blank string requirement", () => {
    const ui = "root = Card([])";
    expect(parseOpenUiArgs({ title: 123, ui })).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ title: "   ", ui })).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ title: "a".repeat(OPENUI_TITLE_MAX), ui })).toEqual({
      ok: true,
      args: { title: "a".repeat(OPENUI_TITLE_MAX), ui },
    });
    expect(parseOpenUiArgs({ title: "a".repeat(OPENUI_TITLE_MAX + 1), ui })).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`${OPENUI_TITLE_MAX}`),
    });
  });

  it("validates required non-empty ui string and UTF-8 byte budget", () => {
    expect(parseOpenUiArgs({})).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ ui: "" })).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ ui: "   \n\t  " })).toMatchObject({ ok: false });
    expect(parseOpenUiArgs({ ui: 42 })).toMatchObject({ ok: false });

    const exactAscii = "a".repeat(OPENUI_MAX_BYTES);
    expect(parseOpenUiArgs({ ui: exactAscii })).toEqual({ ok: true, args: { ui: exactAscii } });
    const overAscii = "a".repeat(OPENUI_MAX_BYTES + 1);
    expect(parseOpenUiArgs({ ui: overAscii })).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`${OPENUI_MAX_BYTES}`),
    });
    // Multi-byte UTF-8 characters (4 bytes each) exceed byte limit while length < limit.
    const overUtf8 = "😀".repeat(OPENUI_MAX_BYTES / 4 + 1);
    expect(overUtf8.length).toBeLessThan(OPENUI_MAX_BYTES);
    expect(parseOpenUiArgs({ ui: overUtf8 })).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`${OPENUI_MAX_BYTES}`),
    });
  });

  it("rejects markdown code fences and OpenUI Cloud protocol markers", () => {
    expect(parseOpenUiArgs({ ui: "```openui\nroot = Card([])\n```" })).toEqual({
      ok: false,
      reason: "Pass raw OpenUI Lang statements without markdown code fences.",
    });
    expect(parseOpenUiArgs({ ui: "  ```\nroot = Card([])" })).toEqual({
      ok: false,
      reason: "Pass raw OpenUI Lang statements without markdown code fences.",
    });
    expect(parseOpenUiArgs({ ui: "root = Card([])\n```  " })).toEqual({
      ok: false,
      reason: "Pass raw OpenUI Lang statements without markdown code fences.",
    });
    expect(
      parseOpenUiArgs({ ui: 'root = Card([])\n]]>openui:patch {"id":"x"}' }),
    ).toEqual({
      ok: false,
      reason: "Pass plain OpenUI Lang 1.0 statements without protocol markers.",
    });
  });

  it("formats concise result text with optional title and warning count", () => {
    expect(openUiResultText({ ui: "root = Card([])" }, 0)).toContain("OpenUI card");
    expect(openUiResultText({ title: "Metrics", ui: "root = Card([])" }, 0)).toContain('"Metrics"');
    expect(openUiResultText({ title: "Metrics", ui: "root = Card([])" }, 0)).not.toContain("warning");
    expect(openUiResultText({ title: "Metrics", ui: "root = Card([])" }, 1)).toContain("1 parser warning");
    expect(openUiResultText({ title: "Metrics", ui: "root = Card([])" }, 3)).toContain("3 parser warnings");
  });
});

describe("extractStreamingOpenUi", () => {
  it("extracts partial fields without throwing", () => {
    expect(extractStreamingOpenUi(null)).toEqual({ title: null, ui: null });
    expect(extractStreamingOpenUi(undefined)).toEqual({ title: null, ui: null });
    expect(extractStreamingOpenUi([])).toEqual({ title: null, ui: null });
    expect(extractStreamingOpenUi("partial")).toEqual({ title: null, ui: null });
    expect(extractStreamingOpenUi({ title: "   ", ui: "" })).toEqual({ title: null, ui: null });
    expect(extractStreamingOpenUi({ title: "  Revenue  ", ui: "root = Card([" })).toEqual({
      title: "Revenue",
      ui: "root = Card([",
    });
    expect(extractStreamingOpenUi({ ui: "root = Card([])" })).toEqual({
      title: null,
      ui: "root = Card([])",
    });
  });
});

describe("validateOpenUiProgram", () => {
  it("accepts valid Card programs with tables, charts, tabs, forms, and reactive state", () => {
    const tableProgram = [
      "root = Card([header, tbl])",
      'header = CardHeader("Quarterly Sales", "FY26")',
      "tbl = Table([c1, c2])",
      'c1 = Col("Quarter", ["Q1", "Q2"])',
      'c2 = Col("Revenue", [120, 145], "number")',
    ].join("\n");
    expect(validateOpenUiProgram(tableProgram)).toEqual({
      ok: true,
      statementCount: 5,
      warnings: [],
    });

    const chartProgram = [
      "root = Card([header, chart])",
      'header = CardHeader("Latency")',
      'chart = BarChart(["Mon", "Tue"], [s1])',
      's1 = Series("p95", [42, 38])',
    ].join("\n");
    expect(validateOpenUiProgram(chartProgram)).toMatchObject({ ok: true, statementCount: 4 });

    const tabsAndFormProgram = [
      "$filter = \"all\"",
      "root = Card([tabs, form, toggleBtn])",
      "tabs = Tabs([t1, t2])",
      't1 = TabItem("overview", "Overview", [txt])',
      't2 = TabItem("details", "Details", [txt])',
      'txt = TextContent("Summary body")',
      'form = Form("feedback", btns, [fc])',
      'fc = FormControl("Notes", inp)',
      'inp = Input("notes", "Add a note")',
      "btns = Buttons([submitBtn])",
      'submitBtn = Button("Send", @ToAssistant("Submit feedback"), "primary")',
      'toggleBtn = Button("Only active", @Set($filter, "active"))',
    ].join("\n");
    expect(validateOpenUiProgram(tabsAndFormProgram)).toMatchObject({ ok: true });
  });

  it("rejects unknown components with actionable guidance referencing omp-ui://openui/spec", () => {
    const res = validateOpenUiProgram(
      'root = Card([bad])\nbad = NonExistentWidget("hello")',
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === "unknown-component")).toBe(true);
      expect(res.reason).toContain(OPENUI_SPEC_URI);
      expect(res.reason).toContain("NonExistentWidget");
    }
  });

  it("rejects missing required positional args and excess args", () => {
    const missing = validateOpenUiProgram("root = Card([c])\nc = BarChart()");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors.some((e) => e.code === "missing-required")).toBe(true);
      expect(missing.reason).toContain(OPENUI_SPEC_URI);
    }

    const excess = validateOpenUiProgram(
      'root = Card([t])\nt = TextContent("hello", "default", "extra-arg")',
    );
    expect(excess.ok).toBe(false);
    if (!excess.ok) {
      expect(excess.errors.some((e) => e.code === "excess-args")).toBe(true);
      expect(excess.reason).toContain(OPENUI_SPEC_URI);
    }
  });

  it("rejects Query() and Mutation() live tool calls", () => {
    const withQuery = validateOpenUiProgram(
      'data = Query("get_metrics", { window: "7d" }, [])\nroot = Card([TextContent("Hi")])',
    );
    expect(withQuery.ok).toBe(false);
    if (!withQuery.ok) {
      expect(withQuery.reason).toContain("Query() and Mutation()");
      expect(withQuery.errors.some((e) => e.source === "query")).toBe(true);
    }

    const withMutation = validateOpenUiProgram(
      'save = Mutation("save_item", { id: 1 })\nroot = Card([TextContent("Hi")])',
    );
    expect(withMutation.ok).toBe(false);
    if (!withMutation.ok) {
      expect(withMutation.reason).toContain("Query() and Mutation()");
      expect(withMutation.errors.some((e) => e.source === "mutation")).toBe(true);
    }
  });

  it("rejects empty or rootless programs with no-root guidance", () => {
    const noRoot = validateOpenUiProgram("just some plain prose with no statements");
    expect(noRoot.ok).toBe(false);
    if (!noRoot.ok) {
      expect(noRoot.errors.some((e) => e.code === "no-root")).toBe(true);
      expect(noRoot.reason).toContain(OPENUI_SPEC_URI);
    }
  });

  it("converts parser exceptions (e.g. deeply nested RangeError) into structured validation failures", () => {
    const deep = `root = Card(${"[".repeat(5000)}${"]".repeat(5000)})`;
    const result = validateOpenUiProgram(deep);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.reason).toContain(OPENUI_SPEC_URI);
    }
  });
});

describe("openUiSpecDocument", () => {
  it("returns non-empty markdown mentioning Card, documenting managed Query() while excluding Mutation(), and aligned with image egress policy", () => {
    const doc = openUiSpecDocument();
    expect(doc.length).toBeGreaterThan(200);
    expect(doc).toContain("Card");
    expect(doc).toContain("Managed OpenUI Artifacts");
    expect(doc).not.toContain("Mutation(");
    expect(doc).not.toMatch(/picsum\.photos|Use real, publicly accessible image URLs|src must be a real image URL|bgImageSrc must be a real URL/i);
  });

  it("ships prompt examples that all validate cleanly against validateOpenUiProgram", () => {
    const doc = openUiSpecDocument();
    const blocks = doc.split(/\nExample \d+ —[^\n]*\n\n/).slice(1);
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    for (const raw of blocks) {
      const program = raw.split(/\n\n(?=[A-Z#])/)[0]!.trim();
      const result = validateOpenUiProgram(program);
      expect(result.ok, result.ok ? undefined : result.reason).toBe(true);
    }
  });
});

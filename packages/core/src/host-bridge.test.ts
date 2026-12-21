import { describe, expect, it } from "vitest";
import {
  HOST_NOTIFY_TOOL_NAME,
  HOST_URI_SCHEME,
  hostToolErrorResult,
  hostToolResult,
  hostToolTextResult,
  hostUriErrorResult,
  hostUriOkResult,
  hostUriReadResult,
  parseHostToolCall,
  parseHostToolCancel,
  parseHostUriCancel,
  parseHostUriRequest,
  parseHostUrl,
  RESERVED_HOST_URI_SCHEMES,
  setHostToolsCommand,
  setHostUriSchemesCommand,
  hostToolsDefinition,
  hostUriSchemeDefinition,
  type RpcHostToolDefinition,
} from "./host-bridge";
import { ARTIFACTS_SPEC_URI, HTML_ARTIFACT_TOOL_NAME } from "./html-artifact";
import {
  OPENUI_SPEC_SECTIONS,
  OPENUI_SPEC_URI,
  OPENUI_TOOL_NAME,
  openUiSpecSectionUri,
} from "./openui-contract";
import { BROWSER_PANE_GUIDE_URI, DISPATCH_GUIDE_URI, VAULT_GUIDE_URI } from "./guides";
import { ISSUE_DRAFT_TOOL_NAME, ISSUE_FILE_TOOL_NAME } from "./issue-tool";
import { THEME_LIST_TOOL_NAME, THEME_SET_TOOL_NAME, THEME_TOOL_NAME } from "./theme-tool";

describe("host registration definitions", () => {
  it("registers omp-ui as a read-only immutable scheme outside the reserved set", () => {
    expect(HOST_URI_SCHEME).toBe("omp-ui");
    expect(RESERVED_HOST_URI_SCHEMES).not.toContain(HOST_URI_SCHEME);
    const definition = hostUriSchemeDefinition();
    expect(definition.scheme).toMatch(/^[a-z][a-z0-9+.-]*$/);
    expect(definition.writable).toBe(false);
    expect(definition.immutable).toBe(true);
    expect(definition.description).toContain("omp-ui://plan");
    expect(definition.description).toContain("omp-ui://sessions");
    expect(definition.description).toContain(DISPATCH_GUIDE_URI);
    expect(definition.description).toContain(VAULT_GUIDE_URI);
    expect(definition.description).toContain(BROWSER_PANE_GUIDE_URI);
    expect(definition.description).toContain(OPENUI_SPEC_URI);
    for (const slug of OPENUI_SPEC_SECTIONS) {
      expect(definition.description).toContain(openUiSpecSectionUri(slug));
    }
    expect(definition.description).toContain(ARTIFACTS_SPEC_URI);
  });

  it("registers notify, render_html, and render_ui as namespaced tools with object parameter schemas", () => {
    const tools = hostToolsDefinition();
    expect(tools.map((tool) => tool.name)).toEqual([
      HOST_NOTIFY_TOOL_NAME,
      HTML_ARTIFACT_TOOL_NAME,
      OPENUI_TOOL_NAME,
    ]);
    for (const tool of tools) {
      // omp rejects the WHOLE set_host_tools command on a name collision; the
      // namespace is what keeps that impossible against built-ins.
      expect(tool.name).toMatch(/^[a-z][a-z0-9._-]*$/);
      expect(tool.parameters.type).toBe("object");
    }
    // Essential: a discoverable tool runs through `write xd://…`, which the
    // transcript records as a write — the artifact card would never render.
    expect(tools[1]).toMatchObject({
      loadMode: "essential",
      parameters: { additionalProperties: false, required: ["title", "html"] },
    });
    expect(tools[1]!.description).toContain("omp-ui_render_ui");
    expect(tools[1]!.description).toContain("sandboxed with NO network");
    // Positive scoping for session-authored visuals (#1744, ADR-0106 amendment).
    expect(tools[1]!.description).toContain("prototype");
    expect(tools[2]).toMatchObject({
      name: OPENUI_TOOL_NAME,
      loadMode: "essential",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["ui"],
        properties: {
          title: { type: "string" },
          ui: { type: "string" },
        },
      },
    });
    expect(tools[2]!.description).toContain(OPENUI_SPEC_URI);
    expect(tools[2]!.description).toContain("Query()");
    expect(tools[2]!.description).toContain("@ToAssistant");
    expect(tools[2]!.description).toContain("Use proactively (without waiting to be asked)");
    expect(tools[2]!.description).toContain("instead of Markdown tables or long prose walls");
    expect(tools[2]!.description).toContain("do not repeat a card's contents in surrounding prose");
  });

  it("publishes object-root host tools without provider-rejected root combinators", () => {
    const tools = hostToolsDefinition({ vault: true, fleet: true, device: true, theme: false, issues: false, artifacts: true, artifactCapture: true, routines: false });
    expect(tools.find(tool => tool.name === "omp-ui_artifact_capture")).toBeDefined();
    for (const tool of tools) {
      expect(tool.parameters.type, tool.name).toBe("object");
      for (const keyword of ["oneOf", "anyOf", "allOf"]) {
        expect(Object.hasOwn(tool.parameters, keyword), `${tool.name}.${keyword}`).toBe(false);
      }
    }
  });

  it("omits Gemini state-exploding JSON Schema keywords across every essential host tool", () => {
    const FORBIDDEN: Record<string, true> = {
      format: true,
      pattern: true,
      minLength: true,
      maxLength: true,
      minItems: true,
      maxItems: true,
      minimum: true,
      maximum: true,
      const: true,
      oneOf: true,
      allOf: true,
      anyOf: true,
    };
    const toolSets = [
      hostToolsDefinition({
        vault: true,
        sessions: true,
        projects: true,
        fleet: true,
        device: true,
        firefox: true,
        theme: true,
        issues: true,
        artifacts: true,
        artifactCapture: true,
        routines: true,
        agents: true,
        secrets: true,
        swarmRole: "coordinator",
        planReviewRole: "planner",
      }),
      hostToolsDefinition({
        vault: false,
        fleet: false,
        device: false,
        theme: false,
        issues: false,
        artifacts: false,
        routines: false,
        planReviewRole: "builder",
      }),
    ];
    const essential = toolSets.flat().filter((tool) => tool.loadMode === "essential");
    expect(essential.length).toBeGreaterThan(0);

    const violations: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach((item, index) => walk(item, `${path}[${index}]`));
        return;
      }
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (Object.hasOwn(FORBIDDEN, key)) {
          violations.push(`${path}.${key}`);
        }
        walk(value, `${path}.${key}`);
      }
    };
    for (const tool of essential) {
      walk(tool.parameters, tool.name);
    }
    expect(violations).toEqual([]);
  });

  it("keeps legacy HTML schema unchanged off, omits artifact_capture until active, and gates capture on both artifacts and artifactCapture", () => {
    const off = hostToolsDefinition();
    const on = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: true, routines: false });
    const onCapture = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: true, artifactCapture: true, routines: false });
    const offCapture = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, artifactCapture: true, routines: false });
    expect((off.find(tool => tool.name === "omp-ui_render_html")!.parameters.properties as Record<string, unknown>).artifact).toBeUndefined();
    expect((on.find(tool => tool.name === "omp-ui_render_html")!.parameters.properties as Record<string, unknown>).artifact).toBeDefined();
    expect(on.find(tool => tool.name === "omp-ui_render_html")!.description).toContain(ARTIFACTS_SPEC_URI);
    expect(on.find(tool => tool.name === "omp-ui_render_ui")!.description).toContain(ARTIFACTS_SPEC_URI);
    expect(on.find(tool => tool.name === "omp-ui_artifact_capture")).toBeUndefined();
    expect(offCapture.find(tool => tool.name === "omp-ui_artifact_capture")).toBeUndefined();
    const capture = onCapture.find(tool => tool.name === "omp-ui_artifact_capture");
    expect(capture).toMatchObject({loadMode: "essential", parameters: {additionalProperties: false, required: ["refreshRequestId", "status"], properties: {status: {enum: ["captured", "failed"]}}}});
    expect(capture!.description).toContain(ARTIFACTS_SPEC_URI);
  });

  it("allows exactly one inline value or file reference for render datasets", () => {
    const tools = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: true, routines: false });
    const render = tools.find(tool => tool.name === HTML_ARTIFACT_TOOL_NAME)!;
    const properties = render.parameters.properties as Record<string, Record<string, unknown>>;
    const artifactProperties = properties.artifact.properties as Record<string, Record<string, unknown>>;
    const dataset = artifactProperties.datasets.items as Record<string, unknown>;
    expect(dataset.type).toBe("object");
    expect(dataset.additionalProperties).toBe(false);
    expect(dataset.required).toEqual(["id", "title", "schema", "provenance"]);
    expect(dataset.oneOf).toBeUndefined();
    const datasetProperties = dataset.properties as Record<string, unknown>;
    expect(Object.keys(datasetProperties).sort()).toEqual(["id", "provenance", "schema", "title", "value", "valueFile"]);
    expect(datasetProperties.value).toEqual({});
    expect(datasetProperties.valueFile).toMatchObject({ type: "string" });
  });

  it("requires inline values and rejects file references for capture datasets", () => {
    const tools = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: true, artifactCapture: true, routines: false });
    const capture = tools.find(tool => tool.name === "omp-ui_artifact_capture")!;
    const properties = capture.parameters.properties as Record<string, Record<string, unknown>>;
    const dataset = properties.datasets.items as Record<string, unknown>;
    expect(dataset.type).toBe("object");
    expect(dataset.additionalProperties).toBe(false);
    expect(dataset.required).toEqual(["id", "title", "schema", "provenance", "value"]);
    expect(dataset.oneOf).toBeUndefined();
    const datasetProperties = dataset.properties as Record<string, unknown>;
    expect(Object.keys(datasetProperties).sort()).toEqual(["id", "provenance", "schema", "title", "value"]);
    expect(datasetProperties.value).toEqual({});
    expect(datasetProperties.valueFile).toBeUndefined();
  });

  it("builds registration commands with stable ids and unchanged notify parameters", () => {
    expect(setHostUriSchemesCommand()).toMatchObject({
      id: "omp-ui-host-uri-1",
      type: "set_host_uri_schemes",
      schemes: [{ scheme: "omp-ui", writable: false, immutable: true }],
    });
    expect(setHostUriSchemesCommand("uri-custom")).toMatchObject({ id: "uri-custom" });
    expect(setHostToolsCommand()).toMatchObject({
      id: "omp-ui-host-tools-1",
      type: "set_host_tools",
      tools: [
        {
          name: "omp-ui_notify",
          parameters: {
            type: "object",
            properties: { message: { type: "string" }, title: { type: "string" } },
            required: ["message"],
          },
        },
        { name: "omp-ui_render_html" },
        { name: "omp-ui_render_ui" },
      ],
    });
    expect(setHostToolsCommand({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }, "tools-custom")).toMatchObject({ id: "tools-custom" });
  });

  it("adds exactly ten essential vault tools after the always-on tools only when enabled", () => {
    expect(hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }).map((tool) => tool.name)).toEqual([
      "omp-ui_notify",
      "omp-ui_render_html",
      "omp-ui_render_ui",
    ]);
    const command = setHostToolsCommand({ vault: true, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }, "vault-tools") as {
      id: string;
      type: string;
      tools: RpcHostToolDefinition[];
    };
    expect(command.id).toBe("vault-tools");
    expect(command.type).toBe("set_host_tools");
    expect(command.tools.map((tool) => tool.name)).toEqual([
      "omp-ui_notify",
      "omp-ui_render_html",
      "omp-ui_render_ui",
      "omp-ui_vault_search",
      "omp-ui_vault_read",
      "omp-ui_vault_list",
      "omp-ui_vault_create",
      "omp-ui_vault_append",
      "omp-ui_vault_edit",
      "omp-ui_vault_link",
      "omp-ui_vault_rename",
      "omp-ui_vault_delete",
      "omp-ui_vault_refactor",
    ]);
    for (const tool of command.tools.slice(3)) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9._-]*$/);
      expect(tool.loadMode).toBe("essential");
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
      expect(tool.parameters.properties).toMatchObject({ vault: { type: "string" } });
    }
  });

  it.each([
    [{ vault: false, sessions: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }, ["omp-ui_notify", "omp-ui_render_html", "omp-ui_render_ui"]],
    [
      { vault: false, sessions: true, projects: true, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false },
      [
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        "omp-ui_session_dispatch",
        "omp-ui_session_status",
        "omp-ui_session_send",
        "omp-ui_session_stop",
        "omp-ui_session_finish",
        "omp-ui_session_settle",
        "omp-ui_session_pull",
        "omp-ui_project_list",
        "omp-ui_project_add",
      ],
    ],
    [
      { vault: false, sessions: false, fleet: true, device: false, theme: false, issues: false, artifacts: false, routines: false },
      [
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        "omp-ui_fleet_machines",
        "omp-ui_fleet_exec",
        "omp-ui_fleet_exec_poll",
        "omp-ui_fleet_project",
        "omp-ui_fleet_update",
      ],
    ],
    [
      { vault: true, sessions: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false },
      [
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        "omp-ui_vault_search",
        "omp-ui_vault_read",
        "omp-ui_vault_list",
        "omp-ui_vault_create",
        "omp-ui_vault_append",
        "omp-ui_vault_edit",
        "omp-ui_vault_link",
        "omp-ui_vault_rename",
        "omp-ui_vault_delete",
        "omp-ui_vault_refactor",
      ],
    ],
    [
      { vault: true, sessions: true, projects: true, fleet: true, device: false, theme: false, issues: false, artifacts: false, routines: false },
      [
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        "omp-ui_vault_search",
        "omp-ui_vault_read",
        "omp-ui_vault_list",
        "omp-ui_vault_create",
        "omp-ui_vault_append",
        "omp-ui_vault_edit",
        "omp-ui_vault_link",
        "omp-ui_vault_rename",
        "omp-ui_vault_delete",
        "omp-ui_vault_refactor",
        "omp-ui_session_dispatch",
        "omp-ui_session_status",
        "omp-ui_session_send",
        "omp-ui_session_stop",
        "omp-ui_session_finish",
        "omp-ui_session_settle",
        "omp-ui_session_pull",
        "omp-ui_project_list",
        "omp-ui_project_add",
        "omp-ui_fleet_machines",
        "omp-ui_fleet_exec",
        "omp-ui_fleet_exec_poll",
        "omp-ui_fleet_project",
        "omp-ui_fleet_update",
      ],
    ],
  ])("registers %j as exactly these tools in order", (opts, names) => {
    expect(hostToolsDefinition(opts).map((tool) => tool.name)).toEqual(names);
  });

  it("registers omp-ui_device last as an essential strict object schema when device is on", () => {
    const tools = hostToolsDefinition({ vault: true, fleet: true, device: true, theme: false, issues: false, artifacts: false, routines: false });
    const device = tools[tools.length - 1];
    expect(device?.name).toBe("omp-ui_device");
    expect(device?.loadMode).toBe("essential");
    expect(device?.parameters.type).toBe("object");
    expect(device?.parameters.additionalProperties).toBe(false);
    expect(hostToolsDefinition({ vault: true, fleet: true, device: false, theme: false, issues: false, artifacts: false, routines: false }).map((t) => t.name)).not.toContain("omp-ui_device");
  });

  it("registers the three discoverable theme tools after the device tool and before artifact capture when theme is on", () => {
    const names = hostToolsDefinition({ vault: false, fleet: false, device: true, theme: true, issues: false, artifacts: true, artifactCapture: true, routines: false }).map((t) => t.name);
    expect(names).toEqual([
      "omp-ui_notify",
      "omp-ui_render_html",
      "omp-ui_render_ui",
      "omp-ui_device",
      THEME_TOOL_NAME,
      THEME_SET_TOOL_NAME,
      THEME_LIST_TOOL_NAME,
      "omp-ui_artifact_capture",
    ]);
    const theme = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: true, issues: false, artifacts: false, routines: false });
    for (const tool of theme.slice(3)) {
      expect(tool.loadMode).toBe("discoverable");
      expect(tool.parameters.type).toBe("object");
      for (const key of ["oneOf", "anyOf", "allOf"]) expect(tool.parameters, key).not.toHaveProperty(key);
    }
    expect(hostToolsDefinition().map((t) => t.name)).not.toContain(THEME_TOOL_NAME);
    expect(hostToolsDefinition().map((t) => t.name)).not.toContain(THEME_SET_TOOL_NAME);
    expect(hostToolsDefinition().map((t) => t.name)).not.toContain(THEME_LIST_TOOL_NAME);
  });

  it("registers the two discoverable issue tools after the theme tools and before artifact capture when issues is on, off by default", () => {
    const names = hostToolsDefinition({ vault: false, fleet: false, device: false, theme: true, issues: true, artifacts: true, artifactCapture: true, routines: false }).map((t) => t.name);
    expect(names).toEqual([
      "omp-ui_notify",
      "omp-ui_render_html",
      "omp-ui_render_ui",
      THEME_TOOL_NAME,
      THEME_SET_TOOL_NAME,
      THEME_LIST_TOOL_NAME,
      ISSUE_DRAFT_TOOL_NAME,
      ISSUE_FILE_TOOL_NAME,
      "omp-ui_artifact_capture",
    ]);
    for (const tool of hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: true, artifacts: false, routines: false }).slice(3)) {
      expect(tool.loadMode).toBe("discoverable");
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
      for (const key of ["oneOf", "anyOf", "allOf"]) expect(tool.parameters, key).not.toHaveProperty(key);
    }
    expect(hostToolsDefinition().map((t) => t.name)).not.toContain(ISSUE_DRAFT_TOOL_NAME);
    expect(hostToolsDefinition().map((t) => t.name)).not.toContain(ISSUE_FILE_TOOL_NAME);
  });

  it("advertises session_dispatch and project_list as essential and follow-up session, project_add, and fleet tools as discoverable strict object schemas", () => {
    const sessionAndProject = hostToolsDefinition({ vault: false, sessions: true, projects: true, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }).slice(3);
    for (const tool of sessionAndProject) {
      const expectedMode =
        tool.name === "omp-ui_session_dispatch" || tool.name === "omp-ui_project_list"
          ? "essential"
          : "discoverable";
      expect(tool.loadMode, tool.name).toBe(expectedMode);
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
    }
    expect(sessionAndProject).toHaveLength(9);
    expect(sessionAndProject.map((tool) => tool.parameters.required ?? [])).toEqual([
      ["prompt", "project"],
      [],
      ["dispatchId", "message"],
      ["dispatchId"],
      ["dispatchId"],
      ["dispatchId"],
      ["dispatchId"],
      [],
      ["verb"],
    ]);
    const status = sessionAndProject[1]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(status.waitMs).toMatchObject({ type: "integer", minimum: 0, maximum: 45_000 });
    const send = sessionAndProject[2]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(send).toMatchObject({ dispatchId: { type: "string" }, message: { type: "string" }, mode: { type: "string", enum: ["queue", "steer"] } });
    const finish = sessionAndProject[4]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(finish).toMatchObject({ dispatchId: { type: "string" }, landedOn: { type: "string" } });
    const projectAdd = sessionAndProject[8]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(projectAdd).not.toHaveProperty("machine");

    const fleet = hostToolsDefinition({ vault: false, sessions: false, fleet: true, device: false, theme: false, issues: false, artifacts: false, routines: false }).slice(3);
    for (const tool of fleet) {
      expect(tool.loadMode, tool.name).toBe("discoverable");
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
    }
    expect(fleet).toHaveLength(5);
    expect(fleet.map((tool) => tool.parameters.required ?? [])).toEqual([
      [],
      ["machine", "command"],
      ["machine", "execId"],
      ["machine", "verb"],
      ["machine", "target", "action"],
    ]);
    const exec = fleet[1]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(exec.detach).toMatchObject({ type: "boolean" });
    expect(exec.timeoutMs).toMatchObject({ type: "integer", minimum: 100, maximum: 30 * 60_000 });
    const poll = fleet[2]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(poll).toMatchObject({
      machine: { type: "string" },
      execId: { type: "string" },
      cancel: { type: "boolean" },
      waitMs: { type: "integer", minimum: 0, maximum: 25_000 },
    });
  });

  it("advertises each tool's exact argument types, required fields and defaults", () => {
    const actual = hostToolsDefinition({ vault: true, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false }).slice(3).map((tool) => {
      const properties = tool.parameters.properties as Record<string, Record<string, unknown>>;
      return {
        name: tool.name,
        required: tool.parameters.required,
        properties: Object.fromEntries(Object.entries(properties).map(([name, property]) => {
          const { description: _description, ...schema } = property;
          return [name, schema];
        })),
      };
    });
    expect(actual).toEqual([
      {
        name: "omp-ui_vault_search",
        required: ["query"],
        properties: {
          query: { type: "string" },
          vault: { type: "string" },
          limit: { type: "integer", default: 10 },
        },
      },
      {
        name: "omp-ui_vault_read",
        required: ["path"],
        properties: { path: { type: "string" }, vault: { type: "string" } },
      },
      {
        name: "omp-ui_vault_list",
        required: [],
        properties: { folder: { type: "string" }, vault: { type: "string" } },
      },
      {
        name: "omp-ui_vault_create",
        required: ["title", "body"],
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          project: { type: "boolean", default: true },
          vault: { type: "string" },
        },
      },
      {
        name: "omp-ui_vault_append",
        required: ["path", "text"],
        properties: { path: { type: "string" }, text: { type: "string" }, vault: { type: "string" } },
      },
      {
        name: "omp-ui_vault_edit",
        required: ["path", "baseHash", "content"],
        properties: {
          path: { type: "string" },
          baseHash: { type: "string" },
          content: { type: "string" },
          vault: { type: "string" },
        },
      },
      {
        name: "omp-ui_vault_link",
        required: ["path", "to", "baseHash"],
        properties: {
          path: { type: "string" },
          to: { type: "string" },
          baseHash: { type: "string" },
          vault: { type: "string" },
        },
      },
      {
        name: "omp-ui_vault_rename",
        required: ["path", "to", "baseHash"],
        properties: {
          path: { type: "string" },
          to: { type: "string" },
          baseHash: { type: "string" },
          vault: { type: "string" },
        },
      },
      {
        name: "omp-ui_vault_delete",
        required: ["path", "baseHash"],
        properties: { path: { type: "string" }, baseHash: { type: "string" }, vault: { type: "string" } },
      },
      {
        name: "omp-ui_vault_refactor",
        required: ["into", "content", "sources"],
        properties: {
          into: { type: "string" },
          content: { type: "string" },
          baseHash: { type: "string" },
          sources: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { path: { type: "string" }, baseHash: { type: "string" } },
              required: ["path", "baseHash"],
            },
          },
          tags: { type: "array", items: { type: "string" } },
          project: { type: "boolean", default: true },
          vault: { type: "string" },
        },
      },
    ]);
  });

  it("conditionally registers session secret tools behind opts.secrets without secret arguments", () => {
    const off = hostToolsDefinition({
      vault: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      secrets: false,
    });
    expect(off.some((t) => t.name === "omp-ui_secret_exec" || t.name === "omp-ui_secret_http")).toBe(false);

    const on = hostToolsDefinition({
      vault: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      secrets: true,
    });
    const execTool = on.find((t) => t.name === "omp-ui_secret_exec");
    const httpTool = on.find((t) => t.name === "omp-ui_secret_http");
    expect(execTool).toBeDefined();
    expect(httpTool).toBeDefined();
    for (const tool of [execTool!, httpTool!]) {
      expect(tool.loadMode).toBe("essential");
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
      const props = tool.parameters.properties as Record<string, unknown>;
      expect(props.secret).toBeUndefined();
      expect(props.value).toBeUndefined();
      expect(props.password).toBeUndefined();
      for (const keyword of ["oneOf", "anyOf", "allOf"]) {
        expect(Object.hasOwn(tool.parameters, keyword), `${tool.name}.${keyword}`).toBe(false);
      }
    }
  });

  it("partitions the exact 26 discoverable tools with concise first sentences and keeps essential schema payload under 25K chars (#1654)", () => {
    const all = hostToolsDefinition({
      vault: true,
      sessions: true,
      projects: true,
      fleet: true,
      device: true,
      theme: true,
      issues: true,
      artifacts: true,
      artifactCapture: false,
      routines: true,
      swarmRole: "none",
      secrets: true,
    });
    const expectedDiscoverable = [
      "omp-ui_session_status",
      "omp-ui_session_send",
      "omp-ui_session_stop",
      "omp-ui_session_finish",
      "omp-ui_session_settle",
      "omp-ui_session_pull",
      "omp-ui_project_add",
      "omp-ui_fleet_machines",
      "omp-ui_fleet_exec",
      "omp-ui_fleet_exec_poll",
      "omp-ui_fleet_project",
      "omp-ui_fleet_update",
      THEME_TOOL_NAME,
      THEME_SET_TOOL_NAME,
      THEME_LIST_TOOL_NAME,
      ISSUE_DRAFT_TOOL_NAME,
      ISSUE_FILE_TOOL_NAME,
      "omp-ui_routines_create",
      "omp-ui_routines_update",
      "omp-ui_routines_list",
      "omp-ui_routines_remove",
      "omp-ui_routines_run_now",
      "omp-ui_routines_dry_run",
      "omp-ui_routines_tool_catalog",
      "omp-ui_routines_test_script",
    ];
    const discoverable = all.filter((t) => t.loadMode === "discoverable");
    expect(discoverable.map((t) => t.name)).toEqual(expectedDiscoverable);
    expect(discoverable).toHaveLength(25);
    for (const tool of discoverable) {
      const firstSentence = tool.description.split(/\.\s+/)[0] ?? "";
      expect(firstSentence.length, `${tool.name} first sentence`).toBeGreaterThan(10);
      expect(firstSentence.length, `${tool.name} first sentence`).toBeLessThanOrEqual(160);
    }

    const essential = all.filter((t) => t.loadMode === "essential");
    expect(essential.map((t) => t.name)).toEqual([
      HTML_ARTIFACT_TOOL_NAME,
      OPENUI_TOOL_NAME,
      "omp-ui_vault_search",
      "omp-ui_vault_read",
      "omp-ui_vault_list",
      "omp-ui_vault_create",
      "omp-ui_vault_append",
      "omp-ui_vault_edit",
      "omp-ui_vault_link",
      "omp-ui_vault_rename",
      "omp-ui_vault_delete",
      "omp-ui_vault_refactor",
      "omp-ui_session_dispatch",
      "omp-ui_project_list",
      "omp-ui_device",
      "omp-ui_secret_exec",
      "omp-ui_secret_http",
    ]);
    expect(JSON.stringify(essential).length).toBeLessThan(25_000);
  });
});

describe("parseHostUrl", () => {
  it("splits scheme from resource, lowercase only", () => {
    expect(parseHostUrl("omp-ui://plan")).toEqual({ scheme: "omp-ui", resource: "plan" });
    expect(parseHostUrl("local://x/y.md")).toEqual({ scheme: "local", resource: "x/y.md" });
    expect(parseHostUrl("omp-ui://")).toEqual({ scheme: "omp-ui", resource: "" });
    expect(parseHostUrl("OMP-UI://plan")).toBeNull();
    expect(parseHostUrl("1omp://plan")).toBeNull();
    expect(parseHostUrl("plan")).toBeNull();
  });
});

describe("inbound frame parsers", () => {
  it("parses a well-formed host_tool_call", () => {
    expect(
      parseHostToolCall({
        type: "host_tool_call",
        id: "h1",
        toolCallId: "c1",
        toolName: "omp-ui_notify",
        arguments: { message: "hi" },
      }),
    ).toEqual({ id: "h1", toolCallId: "c1", toolName: "omp-ui_notify", args: { message: "hi" } });
  });

  it("tolerates missing optional fields instead of dropping the call", () => {
    expect(parseHostToolCall({ type: "host_tool_call", id: "h1", toolName: "t" })).toEqual({
      id: "h1",
      toolCallId: null,
      toolName: "t",
      args: undefined,
    });
  });

  it("rejects non-frames, wrong types, and non-string ids", () => {
    expect(parseHostToolCall(null)).toBeNull();
    expect(parseHostToolCall("x")).toBeNull();
    expect(parseHostToolCall({ type: "host_uri_request", id: "h1", operation: "read", url: "omp-ui://plan" })).toBeNull();
    expect(parseHostToolCall({ type: "host_tool_call", id: 7 })).toBeNull();
  });

  it("reads the cancel target id", () => {
    expect(parseHostToolCancel({ type: "host_tool_cancel", id: "c", targetId: "h1" })).toBe("h1");
    expect(parseHostToolCancel({ type: "host_uri_cancel", id: "c", targetId: "h1" })).toBeNull();
    expect(parseHostUriCancel({ type: "host_uri_cancel", id: "c", targetId: "h1" })).toBe("h1");
    expect(parseHostToolCancel({ type: "host_tool_cancel", id: "c" })).toBeNull();
    expect(parseHostUriCancel({ type: "host_uri_cancel", id: 3, targetId: "h1" })).toBeNull();
  });

  it("parses host_uri_request and pins operation to read|write", () => {
    expect(
      parseHostUriRequest({ type: "host_uri_request", id: "h1", operation: "read", url: "omp-ui://plan" }),
    ).toEqual({ id: "h1", operation: "read", url: "omp-ui://plan", content: undefined });
    expect(
      parseHostUriRequest({ type: "host_uri_request", id: "h1", operation: "write", url: "omp-ui://plan", content: "x" }),
    ).toEqual({ id: "h1", operation: "write", url: "omp-ui://plan", content: "x" });
    expect(parseHostUriRequest({ type: "host_uri_request", id: "h1", operation: "delete", url: "omp-ui://plan" })).toBeNull();
    expect(parseHostUriRequest({ type: "host_uri_request", id: "h1", operation: "read" })).toBeNull();
  });
});

describe("result builders", () => {
  it("every tool result carries result.content — omp drops a success frame without it", () => {
    for (const built of [
      hostToolTextResult("h1", "ok"),
      hostToolErrorResult("h1", "bad"),
      hostToolResult("h1", [{ type: "text", text: "note" }], { path: "Note.md" }),
      hostToolResult("h1", [], {}, true),
    ]) {
      const frame = built as Record<string, unknown>;
      expect(frame.type).toBe("host_tool_result");
      expect(frame.id).toBe("h1");
      expect(Array.isArray((frame.result as { content: unknown }).content)).toBe(true);
    }
    expect(hostToolErrorResult("h1", "bad")).toMatchObject({ isError: true });
  });

  it("carries vault details and text/image content without an error flag on success", () => {
    expect(hostToolResult("read-image", [
      { type: "text", text: "Vault Notes · Picture.png" },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
    ], { vaultName: "Notes", path: "Picture.png", createdByOmpUi: null })).toEqual({
      type: "host_tool_result",
      id: "read-image",
      result: {
        content: [
          { type: "text", text: "Vault Notes · Picture.png" },
          { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        ],
        details: { vaultName: "Notes", path: "Picture.png", createdByOmpUi: null },
      },
    });
  });

  it("marks refused vault calls as errors while preserving details and content", () => {
    expect(hostToolResult("edit", [{ type: "text", text: "read it again" }], {
      action: "edit", path: "Note.md",
    }, true)).toEqual({
      type: "host_tool_result",
      id: "edit",
      isError: true,
      result: {
        content: [{ type: "text", text: "read it again" }],
        details: { action: "edit", path: "Note.md" },
      },
    });
  });

  it("uri results carry content+contentType or the error text", () => {
    expect(hostUriReadResult("h1", "# plan", "text/markdown")).toEqual({
      type: "host_uri_result",
      id: "h1",
      content: "# plan",
      contentType: "text/markdown",
    });
    expect(hostUriOkResult("h1")).toEqual({ type: "host_uri_result", id: "h1" });
    expect(hostUriErrorResult("h1", "nope")).toEqual({
      type: "host_uri_result",
      id: "h1",
      isError: true,
      error: "nope",
    });
  });
});

describe("routine tool schemas (#1311)", () => {
  const byName = new Map(
    hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: true })
      .filter((tool) => tool.name.startsWith("omp-ui_routines_"))
      .map((tool) => [tool.name, tool]),
  );

  it("registers the eight routine tools behind the gate", () => {
    expect([...byName.keys()]).toEqual([
      "omp-ui_routines_create",
      "omp-ui_routines_update",
      "omp-ui_routines_list",
      "omp-ui_routines_remove",
      "omp-ui_routines_run_now",
      "omp-ui_routines_dry_run",
      "omp-ui_routines_tool_catalog",
      "omp-ui_routines_test_script",
    ]);
  });

  it("carries workspace, deny and artifact on create and update; enabled only on update", () => {
    const props = (name: string) => byName.get(name)!.parameters.properties as Record<string, unknown>;
    for (const name of ["omp-ui_routines_create", "omp-ui_routines_update"]) {
      expect(props(name)).toMatchObject({
        workspace: { type: "string", enum: ["worktree", "checkout"] },
        deny: { type: "array", items: { type: "string" } },
      });
      expect(props(name)).toHaveProperty("artifact");
    }
    // Create never accepts enabled; update does, and only as a boolean.
    expect(props("omp-ui_routines_create")).not.toHaveProperty("enabled");
    expect(props("omp-ui_routines_update")).toMatchObject({ enabled: { type: "boolean" } });
  });

  it("gives the endpoint tools exact required keys", () => {
    expect(byName.get("omp-ui_routines_list")!.parameters.required ?? []).toEqual([]);
    expect(byName.get("omp-ui_routines_remove")!.parameters.required).toEqual(["id"]);
    expect(byName.get("omp-ui_routines_run_now")!.parameters.required).toEqual(["id"]);
    expect(byName.get("omp-ui_routines_dry_run")!.parameters.required).toEqual(["kind"]);
    expect(byName.get("omp-ui_routines_tool_catalog")!.parameters.required).toEqual(["projectCwd"]);
    expect(byName.get("omp-ui_routines_test_script")!.parameters.required).toEqual(["projectCwd", "command"]);
  });
});

describe("agent authoring tool schemas", () => {
  const byName = new Map(
    hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false, agents: true })
      .filter((tool) => tool.name.startsWith("omp-ui_agents_"))
      .map((tool) => [tool.name, tool]),
  );

  it("registers exactly the three discoverable tools behind the gate", () => {
    expect([...byName.keys()]).toEqual([
      "omp-ui_agents_propose_create",
      "omp-ui_agents_update",
      "omp-ui_agents_list",
    ]);
    for (const tool of byName.values()) {
      expect(tool.loadMode).toBe("discoverable");
      expect(tool.parameters).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("registers none of them by default or when agents is false", () => {
    for (const opts of [hostToolsDefinition(), hostToolsDefinition({ vault: false, fleet: false, device: false, theme: false, issues: false, artifacts: false, routines: false, agents: false })]) {
      expect(opts.map((tool) => tool.name).filter((name) => name.startsWith("omp-ui_agents_"))).toEqual([]);
    }
  });

  it("gives the tools exact required keys and identity-only properties", () => {
    expect(byName.get("omp-ui_agents_propose_create")!.parameters.required).toEqual(["name"]);
    expect(byName.get("omp-ui_agents_update")!.parameters.required).toEqual(["name", "agentId", "expectedRevision"]);
    expect(byName.get("omp-ui_agents_list")!.parameters.required ?? []).toEqual([]);
    const createProps = byName.get("omp-ui_agents_propose_create")!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(createProps).sort()).toEqual([
      "avatar",
      "instructions",
      "modelId",
      "name",
      "promoteSessionId",
      "purpose",
      "thinkingLevel",
      "timeZone",
    ]);
    const updateProps = byName.get("omp-ui_agents_update")!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(updateProps).sort()).toEqual([
      "agentId",
      "avatar",
      "expectedRevision",
      "instructions",
      "modelId",
      "name",
      "purpose",
      "thinkingLevel",
      "timeZone",
    ]);
    // The scope guard: no access-widening field is expressible in any schema.
    for (const forbidden of ["grants", "bindings", "schedules", "mode", "learning", "dailyMicroUsd", "setPrimary", "state", "resume"]) {
      expect(createProps).not.toHaveProperty(forbidden);
      expect(updateProps).not.toHaveProperty(forbidden);
    }
  });

  it("registers the tools after the routines block when both gates are on", () => {
    const names = hostToolsDefinition({
      vault: false, fleet: false, device: false, theme: false, issues: false,
      artifacts: false, routines: true, agents: true,
    }).map((tool) => tool.name);
    const routinesEnd = names.lastIndexOf("omp-ui_routines_test_script");
    const agentsStart = names.indexOf("omp-ui_agents_propose_create");
    expect(routinesEnd).toBeGreaterThanOrEqual(0);
    expect(agentsStart).toBe(routinesEnd + 1);
  });
});

describe("swarm tool schemas (ADR-0103)", () => {
  const baseOpts = {
    vault: false,
    fleet: false,
    device: false,
    theme: false,
    issues: false,
    artifacts: false,
    routines: false,
  };

  it("omits swarm tools when swarmRole is absent or none", () => {
    const noneNames = hostToolsDefinition({ ...baseOpts, swarmRole: "none" }).map((t) => t.name);
    expect(noneNames.filter((n) => n.startsWith("omp-ui_swarm"))).toEqual([]);
    const omittedNames = hostToolsDefinition(baseOpts).map((t) => t.name);
    expect(omittedNames.filter((n) => n.startsWith("omp-ui_swarm"))).toEqual([]);
  });

  it("registers post + read for member and adds coordinator tool for coordinator, all essential", () => {
    const memberTools = hostToolsDefinition({ ...baseOpts, swarmRole: "member" }).filter((t) =>
      t.name.startsWith("omp-ui_swarm"),
    );
    expect(memberTools.map((t) => t.name)).toEqual(["omp-ui_swarm_post", "omp-ui_swarm_read"]);
    expect(memberTools.every((t) => t.loadMode === "essential")).toBe(true);

    const coordTools = hostToolsDefinition({ ...baseOpts, swarmRole: "coordinator" }).filter((t) =>
      t.name.startsWith("omp-ui_swarm"),
    );
    expect(coordTools.map((t) => t.name)).toEqual([
      "omp-ui_swarm",
      "omp-ui_swarm_post",
      "omp-ui_swarm_read",
    ]);
    expect(coordTools.every((t) => t.loadMode === "essential")).toBe(true);

    const coordTool = coordTools.find((t) => t.name === "omp-ui_swarm")!;
    expect(coordTool.parameters.required).toEqual(["action"]);
    const props = coordTool.parameters.properties as Record<string, unknown>;
    expect(props.action).toMatchObject({
      type: "string",
      enum: ["add_member", "set_model", "remove_member", "status", "models", "title", "close"],
    });
    expect(props.waitMs).toMatchObject({
      type: "integer",
    });
    expect(props.provider).toMatchObject({ type: "string" });
    expect(props.excludeProvider).toMatchObject({ type: "string" });
    expect(props.query).toMatchObject({ type: "string" });
    expect(props.limit).toMatchObject({
      type: "integer",
    });
    expect(props.title).toMatchObject({ type: "string" });
    expect(props.machine).toMatchObject({ type: "string" });
    expect(props.requires).toMatchObject({
      type: "array",
      items: { type: "string" },
    });
  });

  it("omits disabled host tool groups and leaks zero cross-references (#1740)", () => {
    const base = {
      vault: false,
      renderUi: true,
      renderHtml: true,
      sessions: true,
      projects: true,
      fleet: true,
      device: false,
      theme: false,
      issues: false,
      artifacts: true,
      routines: true,
    };

    const noUi = hostToolsDefinition({ ...base, renderUi: false });
    expect(noUi.some((t) => t.name === "omp-ui_render_ui")).toBe(false);
    expect(JSON.stringify(noUi)).not.toContain("omp-ui_render_ui");

    const noHtml = hostToolsDefinition({ ...base, renderHtml: false });
    expect(noHtml.some((t) => t.name === "omp-ui_render_html")).toBe(false);

    const noSessions = hostToolsDefinition({ ...base, sessions: false, fleet: false });
    expect(noSessions.some((t) => t.name.startsWith("omp-ui_session_"))).toBe(false);
    const projectListNoSessions = noSessions.find((t) => t.name === "omp-ui_project_list")!;
    expect(projectListNoSessions.description).not.toContain("omp-ui_session_dispatch");
    expect(projectListNoSessions.description).toContain("omp-ui_routines_create");

    const noProjects = hostToolsDefinition({ ...base, projects: false });
    expect(noProjects.some((t) => t.name.startsWith("omp-ui_project_"))).toBe(false);
    const dispatchNoProjects = noProjects.find((t) => t.name === "omp-ui_session_dispatch")!;
    expect(JSON.stringify(dispatchNoProjects.parameters)).not.toContain("omp-ui_project_list");
    const fleetProjectNoProjects = noProjects.find((t) => t.name === "omp-ui_fleet_project")!;
    expect(fleetProjectNoProjects.description).not.toContain("omp-ui_project_add");
    const routineCreateNoProjects = noProjects.find((t) => t.name === "omp-ui_routines_create")!;
    expect(routineCreateNoProjects.description).not.toContain("omp-ui_project_list");

    const uriNoUiNoArtifacts = hostUriSchemeDefinition({ renderUi: false, artifacts: false });
    expect(uriNoUiNoArtifacts.description).not.toContain("omp-ui://openui/spec");
    expect(uriNoUiNoArtifacts.description).not.toContain("omp-ui://artifacts/spec");
  });
});

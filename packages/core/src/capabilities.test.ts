import { describe, expect, it } from "vitest";
import {
  CAPABILITIES_COMMAND,
  CAPABILITY_DESCRIPTION_LIMIT,
  CAPABILITY_MCP_RESOURCES_MAX,
  CAPABILITY_MCP_RESOURCE_FIELD_LIMIT,
  CAPABILITY_STATUS_BYTE_LIMIT,
  capabilitiesMessage,
  capabilityToolMutationMessage,
  parseCapabilitySnapshot,
  parseCapabilityToolMutationRequest,
  type CapabilitySnapshot,
} from "./capabilities";

function tool(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "alpha",
    description: "reads a file",
    descriptionTruncated: false,
    source: "builtin",
    sourcePath: "/omp/tools/alpha.ts",
    enabled: true,
    direct: true,
    mounted: false,
    evalBridge: false,
    mcpServerName: null,
    mcpToolName: null,
    ...overrides,
  };
}

function magicKeyword(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "orchestrate",
    word: "orchestrate",
    requires: ["task"],
    enabled: true,
    ...overrides,
  };
}

function mcpResource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    server: "notes",
    uri: "notes://today",
    label: "Today's notes",
    description: "Daily scratchpad",
    ...overrides,
  };
}

function skill(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "grill",
    description: "grills the plan",
    descriptionTruncated: false,
    filePath: "/skills/grill/SKILL.md",
    source: "user",
    scope: "user",
    hidden: null,
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    processKey: "proc-1",
    sessionId: "session-1",
    revision: 3,
    updatedAt: 1_725_000_000_000,
    ompVersion: "18.1.10",
    skillCommandsEnabled: true,
    skills: { status: "available", items: [skill()] },
    tools: { status: "available", items: [tool()] },
    magicKeywords: { status: "available", items: [magicKeyword()] },
    mcpResources: { status: "available", items: [mcpResource()] },
    toolControl: "available",
    toolMutation: { id: "mut-1", name: "alpha", enabled: true, status: "applied" },
    overrideMutation: { id: "ovr-1", mcpServers: { drive: false }, status: "applied" },
    ...overrides,
  };
}

function parse(value: unknown): CapabilitySnapshot | null {
  return parseCapabilitySnapshot(JSON.stringify(value));
}

describe("parseCapabilitySnapshot", () => {
  it("round-trips a valid full snapshot through a freshly constructed DTO", () => {
    const source = snapshot();
    const parsed = parse(source);
    expect(parsed).not.toBeNull();
    expect(parsed).toEqual(source);
  });

  it("keeps a valid empty roster available, never conflated with unavailable", () => {
    const parsed = parse(
      snapshot({
        skills: { status: "available", items: [] },
        tools: { status: "available", items: [] },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.skills).toEqual({ status: "available", items: [] });
    expect(parsed!.tools).toEqual({ status: "available", items: [] });
    expect(parsed!.skills.status).not.toBe("unavailable");
  });

  it("rejects the WHOLE snapshot when one member is malformed", () => {
    expect(parse(snapshot({ tools: { status: "available", items: [tool(), { name: "broken" }] } }))).toBeNull();
    expect(parse(snapshot({ skills: { status: "available", items: [{ filePath: "/no/name" }] } }))).toBeNull();
  });

  it("drops unknown fields, so smuggled secrets never reach the output DTO", () => {
    const parsed = parse(
      snapshot({
        apiToken: "sk-top-secret",
        skills: { status: "available", items: [skill({ token: "sk-skill-secret" })] },
        tools: { status: "available", items: [tool({ apiKey: "sk-tool-secret" })] },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.skills).toEqual({ status: "available", items: [skill()] });
    expect(parsed!.tools).toEqual({ status: "available", items: [tool()] });
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  it.each([0, 1.5, -2, Number.NaN])("rejects revision %p", (revision) => {
    expect(parse(snapshot({ revision }))).toBeNull();
  });

  it.each([2, 0, "1", null])("rejects version %p", (version) => {
    expect(parse(snapshot({ version }))).toBeNull();
  });

  it.each([null, "soon", Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects non-finite updatedAt %p",
    (updatedAt) => {
      expect(parse(snapshot({ updatedAt }))).toBeNull();
    },
  );

  it("rejects invalid enum members", () => {
    expect(parse(snapshot({ tools: { status: "available", items: [tool({ source: "assistant" })] } }))).toBeNull();
    expect(parse(snapshot({ skills: { status: "available", items: [skill({ scope: "temporary" })] } }))).toBeNull();
    expect(parse(snapshot({ tools: { status: "unavailable", reason: "boom" } }))).toBeNull();
    expect(parse(snapshot({ skills: { status: "present" } }))).toBeNull();
  });

  it("rejects duplicate tool names", () => {
    expect(parse(snapshot({ tools: { status: "available", items: [tool(), tool()] } }))).toBeNull();
  });

  it("enforces the truncation flag against the description length", () => {
    expect(parse(snapshot({ tools: { status: "available", items: [tool({ description: "short", descriptionTruncated: true })] } }))).toBeNull();
    const atCap = parse(
      snapshot({
        tools: {
          status: "available",
          items: [tool({ description: "x".repeat(CAPABILITY_DESCRIPTION_LIMIT), descriptionTruncated: true })],
        },
      }),
    );
    expect(atCap).not.toBeNull();
    const item = atCap!.tools.status === "available" ? atCap!.tools.items[0] : undefined;
    expect(item?.description.length).toBe(CAPABILITY_DESCRIPTION_LIMIT);
    expect(item?.descriptionTruncated).toBe(true);
  });

  it("rejects any description longer than the cap, flagged or not", () => {
    const tooLong = "x".repeat(CAPABILITY_DESCRIPTION_LIMIT + 1);
    expect(parse(snapshot({ tools: { status: "available", items: [tool({ description: tooLong })] } }))).toBeNull();
    expect(parse(snapshot({ skills: { status: "available", items: [skill({ description: tooLong })] } }))).toBeNull();
  });

  it("measures the frame in UTF-8 bytes, not UTF-16 units (astral filler)", () => {
    const fatTools = (description: string) =>
      Array.from({ length: 170 }, (_unused, index) =>
        tool({ name: "tool-" + index, description, sourcePath: null }),
      );
    // 512 astral glyphs are 1024 UTF-16 units but 2048 UTF-8 bytes per tool:
    // every member is structurally valid; only the byte budget says no.
    const astral = "🧠".repeat(512);
    expect(astral.length).toBe(1_024);
    const big = JSON.stringify(snapshot({ tools: { status: "available", items: fatTools(astral) } }));
    expect(Buffer.byteLength(big, "utf8")).toBeGreaterThan(CAPABILITY_STATUS_BYTE_LIMIT);
    expect(parseCapabilitySnapshot(big)).toBeNull();

    const sameShape = JSON.stringify(
      snapshot({ tools: { status: "available", items: fatTools("a".repeat(1_024)) } }),
    );
    expect(Buffer.byteLength(sameShape, "utf8")).toBeLessThanOrEqual(CAPABILITY_STATUS_BYTE_LIMIT);
    expect(parseCapabilitySnapshot(sameShape)).not.toBeNull();
  });

  it("rejects non-text and non-object frames", () => {
    expect(parseCapabilitySnapshot(undefined)).toBeNull();
    expect(parseCapabilitySnapshot("")).toBeNull();
    expect(parseCapabilitySnapshot("not json")).toBeNull();
    expect(parseCapabilitySnapshot("[1,2]")).toBeNull();
    expect(parseCapabilitySnapshot('{"version":1}')).toBeNull();
  });

  it("maps a legacy snapshot without control fields to read-only defaults", () => {
    const legacy = snapshot();
    delete legacy.toolControl;
    delete legacy.toolMutation;
    delete legacy.overrideMutation;
    const parsed = parse(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed!.toolControl).toBe("unsupported");
    expect(parsed!.toolMutation).toBeNull();
    expect(parsed!.overrideMutation).toBeNull();
  });

  it("accepts a legacy snapshot that publishes xdev instead of mounted", () => {
    const legacyTool = tool();
    delete legacyTool.mounted;
    legacyTool.xdev = true;
    const parsed = parse(snapshot({ tools: { status: "available", items: [legacyTool] } }));
    expect(parsed).not.toBeNull();
    expect(parsed!.tools.status === "available" && parsed!.tools.items[0]?.mounted).toBe(true);
  });

  it.each([
    { toolControl: null },
    { toolControl: "maybe" },
    { toolMutation: "applied" },
    { toolMutation: { id: "", name: "alpha", enabled: true, status: "applied" } },
    { toolMutation: { id: "m", name: "", enabled: true, status: "applied" } },
    { toolMutation: { id: "m", name: "alpha", enabled: "yes", status: "applied" } },
    { toolMutation: { id: "m", name: "alpha", enabled: true, status: "done" } },
    { toolMutation: { id: "m", name: "alpha", enabled: true } },
  ])("rejects malformed present control fields %p", (overrides) => {
    expect(parse(snapshot(overrides))).toBeNull();
  });

  it("maps a malformed overrideMutation to null — never a whole-snapshot rejection", () => {
    for (const bad of [
      "applied",
      { id: "", mcpServers: {}, status: "applied" },
      { id: "m", mcpServers: { drive: "no" }, status: "applied" },
      { id: "m", mcpServers: {}, status: "done" },
    ]) {
      const parsed = parse(snapshot({ overrideMutation: bad }));
      expect(parsed).not.toBeNull();
      expect(parsed!.overrideMutation).toBeNull();
    }
  });

  it("never lets a malformed toolMutation enter the DTO as null", () => {
    const parsed = parse(snapshot({ toolMutation: null }));
    expect(parsed).not.toBeNull();
    expect(parsed!.toolMutation).toBeNull();
  });

  it("parses a valid magic keyword section", () => {
    const parsed = parse(
      snapshot({
        magicKeywords: {
          status: "available",
          items: [
            magicKeyword(),
            magicKeyword({ id: "jevify", word: "jevify", requires: ["eval"], enabled: false }),
            magicKeyword({ id: "ultrathink", word: "ultrathink", requires: [] }),
          ],
        },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.magicKeywords).toEqual({
      status: "available",
      items: [
        { id: "orchestrate", word: "orchestrate", requires: ["task"], enabled: true },
        { id: "jevify", word: "jevify", requires: ["eval"], enabled: false },
        { id: "ultrathink", word: "ultrathink", requires: [], enabled: true },
      ],
    });
  });

  it("reports a missing keyword section as unavailable, not empty", () => {
    const legacy = snapshot();
    delete legacy.magicKeywords;
    const parsed = parse(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed!.magicKeywords).toEqual({ status: "unavailable", reason: "missing-api" });
  });

  it.each([
    { magicKeywords: { status: "available", items: [magicKeyword(), magicKeyword()] } },
    { magicKeywords: { status: "available", items: [magicKeyword({ enabled: "yes" })] } },
    { magicKeywords: { status: "available", items: [magicKeyword({ requires: "task" })] } },
    { magicKeywords: { status: "available", items: [magicKeyword({ requires: ["task", 4] })] } },
    { magicKeywords: { status: "available", items: [magicKeyword({ id: "" })] } },
    { magicKeywords: { status: "available", items: [magicKeyword({ word: "" })] } },
    { magicKeywords: { status: "present" } },
  ])("rejects a malformed magic keyword section %p", (overrides) => {
    expect(parse(snapshot(overrides))).toBeNull();
  });

  it("reports a missing mcpResources section as unavailable/missing-api for rolling upgrades", () => {
    const legacy = snapshot();
    delete legacy.mcpResources;
    const parsed = parse(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed!.mcpResources).toEqual({ status: "unavailable", reason: "missing-api" });
  });

  it("accepts distinct servers sharing a URI and strips control chars in mcpResources", () => {
    const parsed = parse(
      snapshot({
        mcpResources: {
          status: "available",
          items: [
            mcpResource({ server: "alpha", uri: "doc://1", label: "Doc\nOne", description: "a\tb" }),
            mcpResource({ server: "beta", uri: "doc://1", label: "Doc Two", description: "" }),
          ],
        },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.mcpResources).toEqual({
      status: "available",
      items: [
        { server: "alpha", uri: "doc://1", label: "Doc One", description: "a b" },
        { server: "beta", uri: "doc://1", label: "Doc Two", description: "" },
      ],
    });
  });

  it.each([
    { mcpResources: { status: "available", items: [mcpResource(), mcpResource()] } },
    { mcpResources: { status: "available", items: [mcpResource({ server: "" })] } },
    { mcpResources: { status: "available", items: [mcpResource({ uri: "" })] } },
    { mcpResources: { status: "available", items: [mcpResource({ label: "" })] } },
    { mcpResources: { status: "available", items: [mcpResource({ description: 42 })] } },
    {
      mcpResources: {
        status: "available",
        items: [mcpResource({ label: "x".repeat(CAPABILITY_MCP_RESOURCE_FIELD_LIMIT + 1) })],
      },
    },
    {
      mcpResources: {
        status: "available",
        items: [mcpResource({ description: "x".repeat(CAPABILITY_MCP_RESOURCE_FIELD_LIMIT + 1) })],
      },
    },
    {
      mcpResources: {
        status: "available",
        items: Array.from({ length: CAPABILITY_MCP_RESOURCES_MAX + 1 }, (_, i) =>
          mcpResource({ uri: `notes://${i}` }),
        ),
      },
    },
    { mcpResources: { status: "present" } },
  ])("rejects a malformed mcpResources section %p", (overrides) => {
    expect(parse(snapshot(overrides))).toBeNull();
  });
});

describe("capabilitiesMessage", () => {
  it("is the hidden slash command that arms the bridge", () => {
    expect(capabilitiesMessage()).toBe("/omp-ui-capabilities");
    expect(capabilitiesMessage()).toBe("/" + CAPABILITIES_COMMAND);
  });
});

describe("capabilityToolMutationMessage + parse", () => {
  const request = {
    id: "req-1",
    processKey: "proc-1",
    sessionId: "session-1",
    name: "web search",
    enabled: false,
    expiresAt: 1_725_000_000_000,
  };

  it("carries the exact JSON payload behind the tool verb", () => {
    const message = capabilityToolMutationMessage(request);
    expect(message.startsWith(`/${CAPABILITIES_COMMAND} tool `)).toBe(true);
    const args = message.slice(1 + CAPABILITIES_COMMAND.length + 1);
    expect(parseCapabilityToolMutationRequest(args)).toEqual(request);
  });

  it("keeps the no-args arm path distinct from any mutation verb", () => {
    expect(capabilitiesMessage()).toBe("/omp-ui-capabilities");
    expect(parseCapabilityToolMutationRequest("")).toBeNull();
    expect(parseCapabilityToolMutationRequest("alpha beta")).toBeNull();
  });

  it("round-trips a null session id and exact punctuation in names", () => {
    const variant = { ...request, sessionId: null, name: "mcp:server/tool (v2)" };
    const args = capabilityToolMutationMessage(variant).slice(1 + CAPABILITIES_COMMAND.length + 1);
    expect(parseCapabilityToolMutationRequest(args)).toEqual(variant);
  });

  it.each([
    "tool not-json",
    "tool {}",
    `tool ${JSON.stringify({ ...request, extra: 1 })}`,
    `tool ${JSON.stringify({ ...request, enabled: "true" })}`,
    `tool ${JSON.stringify({ ...request, id: "" })}`,
    `tool ${JSON.stringify({ ...request, name: "" })}`,
    `tool ${JSON.stringify({ ...request, sessionId: 4 })}`,
    `tool ${JSON.stringify({ ...request, expiresAt: "soon" })}`,
    `tool ${JSON.stringify({ ...request, expiresAt: Number.NaN })}`,
    `tool ${JSON.stringify({ ...request, expiresAt: Number.POSITIVE_INFINITY })}`,
    JSON.stringify(request),
  ])("rejects malformed mutation args %p", (args) => {
    expect(parseCapabilityToolMutationRequest(args)).toBeNull();
  });
});

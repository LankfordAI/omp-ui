import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";
import {
  STANDING_GUIDANCE_COMMAND,
  STANDING_GUIDANCE_SECTION_IDS,
  STANDING_GUIDANCE_SECTION_MAX,
  STANDING_GUIDANCE_TOTAL_MAX,
  formatStandingGuidanceBlock,
  standingGuidanceClearMessage,
  standingGuidanceExtensionPath,
  standingGuidanceSetMessage,
  writeStandingGuidanceExtension,
  type StandingGuidanceSectionId,
  type StandingGuidanceSections,
} from "./standing-guidance-extension";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-standing-guidance-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Notice {
  message: string;
  level: string | undefined;
}

interface BeforeAgentStartEvent {
  reason?: string;
  systemPrompt?: string[];
}

interface BeforeAgentStartResult {
  systemPrompt: string[];
}

interface Instance {
  invoke(args: string): Promise<void>;
  beforeAgentStart(event: BeforeAgentStartEvent): BeforeAgentStartResult | undefined;
  notices: Notice[];
}

/** Loads the generated extension module once and returns a factory to instantiate sibling sessions. */
function loadFactory(): (api: unknown) => void {
  const file = writeStandingGuidanceExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  const outputText = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", outputText)(loaded, loaded.exports);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated standing guidance extension has no default factory");
  return factory;
}

function instantiate(factory: (api: unknown) => void): Instance {
  const notices: Notice[] = [];
  let commandHandler: ((args: string, ctx: unknown) => Promise<void> | void) | undefined;
  let beforeStartHandler:
    | ((event: BeforeAgentStartEvent) => BeforeAgentStartResult | undefined)
    | undefined;

  factory({
    registerCommand: (name: string, options: { handler: typeof commandHandler }): void => {
      expect(name).toBe(STANDING_GUIDANCE_COMMAND);
      commandHandler = options.handler;
    },
    on: (
      event: string,
      fn: (ev: BeforeAgentStartEvent) => BeforeAgentStartResult | undefined,
    ): void => {
      if (event === "before_agent_start") beforeStartHandler = fn;
    },
  });

  const ctx = {
    ui: {
      notify: (message: string, level?: string): void => {
        notices.push({ message, level });
      },
    },
  };

  return {
    invoke: async (args) => {
      if (!commandHandler) throw new Error("generated extension registered no command");
      await commandHandler(args, ctx);
    },
    beforeAgentStart: (event) => {
      if (!beforeStartHandler) throw new Error("generated extension registered no before_agent_start handler");
      return beforeStartHandler(event);
    },
    notices,
  };
}

function commandArgs(message: string): string {
  const prefix = `/${STANDING_GUIDANCE_COMMAND} `;
  expect(message.startsWith(prefix)).toBe(true);
  return message.slice(prefix.length);
}

describe("writeStandingGuidanceExtension (#1655)", () => {
  it("writes into the lineage dir, overwrites a stale copy, and strictly typechecks", () => {
    const lineage = path.join(tempLineage(), "nested");
    const file = writeStandingGuidanceExtension(lineage);
    expect(file).toBe(standingGuidanceExtensionPath(lineage));
    expect(path.basename(file)).toBe("omp-ui-standing-guidance.ts");
    fs.writeFileSync(file, "// stale\n", "utf8");
    writeStandingGuidanceExtension(lineage);
    expect(fs.readFileSync(file, "utf8")).not.toBe("// stale\n");
    typecheckGeneratedExtension(file);
  });

  it("formats sections in canonical order and returns null when empty", () => {
    expect(formatStandingGuidanceBlock({})).toBeNull();
    expect(formatStandingGuidanceBlock({ openUi: "" })).toBeNull();
    expect(
      formatStandingGuidanceBlock({
        openUi: "D",
        browserPane: "C",
        knowledgeVault: "B",
        projectScope: "A",
      }),
    ).toBe("A\n\nB\n\nC\n\nD");
  });
});

describe("standing guidance runtime contract (#1655)", () => {
  it("renders canonical section order regardless of JSON key order and stays byte-stable across turns", async () => {
    const factory = loadFactory();
    const root = instantiate(factory);

    // Reverse key order in wire JSON; output must match STANDING_GUIDANCE_SECTION_IDS.
    const rawReversed = JSON.stringify({
      openUi: "openui-text",
      browserPane: "browser-text",
      knowledgeVault: "vault-text",
      projectScope: "scope-text",
    });
    await root.invoke(`set ${rawReversed}`);
    expect(root.notices).toEqual([]);

    const base = ["base-system-block", "<project-context>ctx</project-context>"];
    const turn1 = root.beforeAgentStart({ reason: "prompt", systemPrompt: base });
    const turn2 = root.beforeAgentStart({ reason: "prompt", systemPrompt: base });
    const expectedBlock = formatStandingGuidanceBlock({
      projectScope: "scope-text",
      knowledgeVault: "vault-text",
      browserPane: "browser-text",
      openUi: "openui-text",
    })!;

    expect(turn1).toEqual({ systemPrompt: [...base, expectedBlock] });
    expect(turn2).toEqual(turn1);
    // Exact byte identity and untouched base entries.
    expect(turn2?.systemPrompt.at(-1)).toBe(turn1?.systemPrompt.at(-1));
    expect(turn1?.systemPrompt.slice(0, 2)).toEqual(base);
    expect(expectedBlock).toBe("scope-text\n\nvault-text\n\nbrowser-text\n\nopenui-text");
  });

  it("is idempotent when event.systemPrompt already carries the block", async () => {
    const root = instantiate(loadFactory());
    await root.invoke(commandArgs(standingGuidanceSetMessage({ projectScope: "scope-only" })));
    const first = root.beforeAgentStart({ reason: "prompt", systemPrompt: ["base"] });
    expect(first).toEqual({ systemPrompt: ["base", "scope-only"] });
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: first!.systemPrompt })).toBeUndefined();
  });

  it("returns undefined on reason === 'revive', when unarmed, or when systemPrompt is not an array", async () => {
    const root = instantiate(loadFactory());
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["base"] })).toBeUndefined();

    await root.invoke(commandArgs(standingGuidanceSetMessage({ projectScope: "scope-text" })));
    expect(root.beforeAgentStart({ reason: "revive", systemPrompt: ["base"] })).toBeUndefined();
    expect(root.beforeAgentStart({ reason: "prompt" })).toBeUndefined();
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: "not-an-array" as unknown as string[] })).toBeUndefined();
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["base"] })).toEqual({
      systemPrompt: ["base", "scope-text"],
    });
  });

  it("isolates sibling factory instances (Task subagents) with zero module-level state leakage", async () => {
    const factory = loadFactory();
    const root = instantiate(factory);
    const subagent = instantiate(factory);

    await root.invoke(
      commandArgs(
        standingGuidanceSetMessage({
          projectScope: "parent-scope",
          browserPane: "parent-pane",
        }),
      ),
    );
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["p"] })).toEqual({
      systemPrompt: ["p", "parent-scope\n\nparent-pane"],
    });
    // Subagent started from the exact same transpiled module stays unarmed.
    expect(subagent.beforeAgentStart({ reason: "prompt", systemPrompt: ["s"] })).toBeUndefined();
  });

  it("supports partial set merges, null-value clears, and clear <sectionId>", async () => {
    const root = instantiate(loadFactory());
    await root.invoke(
      commandArgs(
        standingGuidanceSetMessage({
          projectScope: "scope-1",
          browserPane: "pane-1",
        }),
      ),
    );
    // Merge openUi without clobbering existing sections.
    await root.invoke(commandArgs(standingGuidanceSetMessage({ openUi: "openui-1" })));
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toEqual({
      systemPrompt: ["b", "scope-1\n\npane-1\n\nopenui-1"],
    });

    // Clear one key via null inside set.
    await root.invoke(`set ${JSON.stringify({ browserPane: null, projectScope: "scope-2" })}`);
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toEqual({
      systemPrompt: ["b", "scope-2\n\nopenui-1"],
    });

    // Clear via explicit clear subcommand.
    await root.invoke(commandArgs(standingGuidanceClearMessage("openUi")));
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toEqual({
      systemPrompt: ["b", "scope-2"],
    });

    // Clearing the last section returns to unarmed (undefined).
    await root.invoke(commandArgs(standingGuidanceClearMessage("projectScope")));
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toBeUndefined();
    expect(root.notices).toEqual([]);
  });

  it.each([
    ["malformed JSON", "set {bad"],
    ["empty object", "set {}"],
    ["array payload", "set []"],
    ["primitive payload", 'set "hi"'],
    ["null payload", "set null"],
    ["unknown section key", `set ${JSON.stringify({ unknownKey: "x" })}`],
    ["empty string value", `set ${JSON.stringify({ projectScope: "" })}`],
    ["non-string value", `set ${JSON.stringify({ projectScope: 42 })}`],
    ["over-cap section", `set ${JSON.stringify({ projectScope: "a".repeat(STANDING_GUIDANCE_SECTION_MAX + 1) })}`],
    [
      "over-cap combined total",
      `set ${JSON.stringify({
        projectScope: "a".repeat(STANDING_GUIDANCE_SECTION_MAX),
        knowledgeVault: "b".repeat(STANDING_GUIDANCE_SECTION_MAX),
        browserPane: "c",
      })}`,
    ],
    ["clear unknown section", "clear nope"],
  ])("rejects %s with a warning and keeps prior state intact", async (_label, badArgs) => {
    const root = instantiate(loadFactory());
    await root.invoke(commandArgs(standingGuidanceSetMessage({ projectScope: "good" })));
    await root.invoke(badArgs);
    expect(root.notices).toEqual([
      { message: "omp-ui standing guidance: malformed payload", level: "warning" },
    ]);
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toEqual({
      systemPrompt: ["b", "good"],
    });
  });

  it("warns on an unknown verb and preserves prior state", async () => {
    const root = instantiate(loadFactory());
    await root.invoke(commandArgs(standingGuidanceSetMessage({ openUi: "good" })));
    await root.invoke("bogus arg");
    expect(root.notices).toEqual([
      { message: "omp-ui standing guidance: unknown command", level: "warning" },
    ]);
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: ["b"] })).toEqual({
      systemPrompt: ["b", "good"],
    });
  });

  it("accepts a combined block at exactly STANDING_GUIDANCE_TOTAL_MAX", async () => {
    const root = instantiate(loadFactory());
    const sections: StandingGuidanceSections = {
      projectScope: "a".repeat(STANDING_GUIDANCE_SECTION_MAX),
      knowledgeVault: "b".repeat(STANDING_GUIDANCE_TOTAL_MAX - STANDING_GUIDANCE_SECTION_MAX - 2),
    };
    const expected = formatStandingGuidanceBlock(sections)!;
    expect(expected.length).toBe(STANDING_GUIDANCE_TOTAL_MAX);
    await root.invoke(commandArgs(standingGuidanceSetMessage(sections)));
    expect(root.notices).toEqual([]);
    expect(root.beforeAgentStart({ reason: "prompt", systemPrompt: [] })).toEqual({
      systemPrompt: [expected],
    });
  });

  it("exposes all four canonical section ids in fixed order", () => {
    const ids: readonly StandingGuidanceSectionId[] = STANDING_GUIDANCE_SECTION_IDS;
    expect(ids).toEqual(["projectScope", "knowledgeVault", "browserPane", "openUi"]);
  });
});

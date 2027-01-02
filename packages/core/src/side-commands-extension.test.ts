import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDE_COMMANDS_COMMAND,
  SIDE_COMMANDS_RENDER_ARG_PREFIX,
  SIDE_COMMANDS_STATUS_BYTE_LIMIT,
  SIDE_COMMANDS_STATUS_KEY,
  SIDE_THINKING_ARM_ARG,
  SIDE_THINKING_BYTE_LIMIT,
  SIDE_THINKING_STATUS_KEY,
  parseSideCommandsSnapshot,
  parseSideThinkingSnapshot,
  sideCommandRenderMessage,
  type SideCommandRenderRequest,
  type SideCommandsSnapshot,
  type SideThinkingSnapshot,
} from "./side-commands";
import { BTW_QUESTION_CHAR_LIMIT } from "./side-questions";
import { sideCommandsExtensionPath, writeSideCommandsExtension } from "./side-commands-extension";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-side-commands-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------------ fixtures

/** The literal specifiers the generated bridge imports (ADR-0036). */
const SLASH_COMMANDS_MODULE = "@oh-my-pi/pi-coding-agent/extensibility/slash-commands";
const CONFIG_REGISTRY_MODULE = "@oh-my-pi/pi-coding-agent/config/registry";

type RenderFn = (command: unknown, args: string) => unknown;

interface EphemeralCall {
  receiver: unknown;
  args: unknown[];
}

interface Session {
  slashCommands: unknown;
  settings: Record<string, unknown>;
  sessionManager: { getSessionId: () => string | null };
  prompts: string[];
  ephemeralCalls: EphemeralCall[];
  ephemeralImpl: ((...args: unknown[]) => unknown) | null;
  prompt(text: string): Promise<boolean>;
  runEphemeralTurn(...args: unknown[]): unknown;
  dispose(): void;
}

interface Harness {
  AgentSession: new (slashCommands: unknown) => Session;
  invoke: (args: string) => Promise<void>;
  arm: () => Promise<void>;
  armThinking: () => Promise<void>;
  render: (request: SideCommandRenderRequest) => Promise<void>;
  snapshot: () => SideCommandsSnapshot;
  statuses: SideCommandsSnapshot[];
  thinkingEvents: Array<SideThinkingSnapshot | undefined>;
  /** Every renderFileSlashCommand call the bridge made, verbatim. */
  renderCalls: Array<{ command: unknown; args: string }>;
}

interface HarnessOptions {
  /** omp's renderFileSlashCommand; defaults to echoing the args into a question. */
  render?: RenderFn;
  /** False: the literal specifier does not resolve in this module space. */
  module?: boolean;
  /** False: the config registry specifier does not resolve. */
  configRegistry?: boolean;
  /** When true, setStatus throws on the side-thinking key. */
  throwOnThinkingStatus?: boolean;
}

function harness(options: HarnessOptions = {}): Harness {
  const file = writeSideCommandsExtension(tempLineage());
  const outputText = transpileGeneratedExtension(fs.readFileSync(file, "utf8"), "cjs");
  const renderCalls: Harness["renderCalls"] = [];
  const render = options.render ?? ((_command: unknown, args: string): unknown => "Sitrep about " + args);
  // CommonJS output lowers the bridge's literal import() to require(), so
  // this fake is the whole module space the bridge can see.
  const fakeRequire = (specifier: string): unknown => {
    if (options.module === false) {
      throw new Error("Cannot find package '@oh-my-pi/pi-coding-agent' from " + specifier);
    }
    if (specifier === SLASH_COMMANDS_MODULE) {
      return {
        renderFileSlashCommand: (command: unknown, args: string): unknown => {
          renderCalls.push({ command, args });
          return render(command, args);
        },
      };
    }
    if (specifier === CONFIG_REGISTRY_MODULE) {
      if (options.configRegistry === false) {
        throw new Error("Cannot find package '@oh-my-pi/pi-coding-agent' from " + specifier);
      }
      return {
        lookup: (id: string) => ({
          get: (settings: Record<string, unknown>) => settings[id],
        }),
      };
    }
    throw new Error("generated bridge required an unowned module: " + specifier);
  };
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", "require", outputText)(loaded, loaded.exports, fakeRequire);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated side-commands extension has no default factory");

  const statuses: SideCommandsSnapshot[] = [];
  const thinkingEvents: Array<SideThinkingSnapshot | undefined> = [];
  let handler: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;

  class FakeAgentSession {
    slashCommands: unknown;
    settings: Record<string, unknown> = {
      hideThinkingBlock: false,
      proseOnlyThinking: true,
      expandThinkingBlocks: false,
    };
    sessionManager: { getSessionId: () => string | null } = {
      getSessionId: () => "sess-1",
    };
    prompts: string[] = [];
    ephemeralCalls: EphemeralCall[] = [];
    ephemeralImpl: ((...args: unknown[]) => unknown) | null = null;

    constructor(slashCommands: unknown) {
      this.slashCommands = slashCommands;
    }

    prompt(text: string): Promise<boolean> {
      this.prompts.push(text);
      return Promise.resolve(true);
    }

    runEphemeralTurn(...args: unknown[]): unknown {
      this.ephemeralCalls.push({ receiver: this, args });
      if (this.ephemeralImpl !== null) return this.ephemeralImpl.call(this, ...args);
      return Promise.resolve("ok");
    }

    dispose(): void {
      /* noop */
    }
  }

  factory({
    pi: { AgentSession: FakeAgentSession },
    registerCommand: (name: string, registered: { handler: typeof handler }): void => {
      expect(name).toBe(SIDE_COMMANDS_COMMAND);
      handler = registered.handler;
    },
  });

  const invoke = async (args: string): Promise<void> => {
    if (!handler) throw new Error("generated extension registered no command");
    await handler(args, {
      ui: {
        setStatus: (key: string, text: string | undefined): void => {
          if (key === SIDE_THINKING_STATUS_KEY) {
            if (options.throwOnThinkingStatus) throw new Error("status channel failed");
            if (text === undefined) {
              thinkingEvents.push(undefined);
              return;
            }
            const parsed = parseSideThinkingSnapshot(text);
            if (parsed === null) throw new Error("published invalid side-thinking snapshot: " + text);
            thinkingEvents.push(parsed);
            return;
          }
          expect(key).toBe(SIDE_COMMANDS_STATUS_KEY);
          const snapshot = parseSideCommandsSnapshot(text);
          if (snapshot === null) throw new Error("published a snapshot the shared wire parser rejects: " + text);
          statuses.push(snapshot);
        },
      },
    });
  };

  return {
    AgentSession: FakeAgentSession as unknown as Harness["AgentSession"],
    invoke,
    arm: () => invoke(""),
    armThinking: () => invoke(SIDE_THINKING_ARM_ARG),
    // omp hands the handler everything after the command name.
    render: (request) => invoke(sideCommandRenderMessage(request).slice(`/${SIDE_COMMANDS_COMMAND} `.length)),
    snapshot: (): SideCommandsSnapshot => {
      const value = statuses.at(-1);
      if (!value) throw new Error("the bridge published no snapshot");
      return value;
    },
    statuses,
    thinkingEvents,
    renderCalls,
  };
}

/** Binds a root by prompting, as omp's first dispatched prompt does. */
async function bound(h: Harness, slashCommands: unknown): Promise<Session> {
  const root = new h.AgentSession(slashCommands);
  await root.prompt("hello");
  return root;
}

const SITREP = { name: "sitrep", side: true, content: "Give a sitrep about $ARGUMENTS" };
const PLAIN = { name: "plain", content: "Say $ARGUMENTS" };

// ------------------------------------------------------------------- tests

describe("writeSideCommandsExtension", () => {
  it("writes the bridge into the lineage dir and is rewritten on every spawn", () => {
    const lineage = path.join(tempLineage(), "nested");
    const file = writeSideCommandsExtension(lineage);
    expect(file).toBe(sideCommandsExtensionPath(lineage));
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, "// stale\n", "utf8");
    writeSideCommandsExtension(lineage);
    expect(fs.readFileSync(file, "utf8")).toContain(JSON.stringify(SIDE_COMMANDS_STATUS_KEY));
  });

  it("emits a generated source that strictly typechecks and carries the wire contract", () => {
    const file = writeSideCommandsExtension(tempLineage());
    typecheckGeneratedExtension(file);
    const source = fs.readFileSync(file, "utf8");
    for (const constant of [SIDE_COMMANDS_COMMAND, SIDE_COMMANDS_STATUS_KEY, SIDE_COMMANDS_RENDER_ARG_PREFIX]) {
      expect(source).toContain(JSON.stringify(constant));
    }
    expect(source).toContain(String(SIDE_COMMANDS_STATUS_BYTE_LIMIT));
    expect(source).toContain(String(BTW_QUESTION_CHAR_LIMIT));
    expect(source).toContain(JSON.stringify(SLASH_COMMANDS_MODULE));
  });
});

describe("side-commands bridge arm", () => {
  it("publishes only the root's side: true file commands, deduped and sorted", async () => {
    const h = harness();
    const root = await bound(h, [
      { name: "zeta", side: true },
      PLAIN,
      { name: "alpha", side: true },
      { name: "stringly", side: "true" },
      { name: "", side: true },
      { side: true },
      null,
      ["array", true],
      { name: "alpha", side: true },
    ]);
    await h.arm();
    const snapshot = h.snapshot();
    expect(snapshot.version).toBe(1);
    expect(snapshot.processKey).not.toBe("");
    expect(snapshot.available).toBe(true);
    expect(snapshot.unavailable).toBeNull();
    expect(snapshot.commands).toEqual(["alpha", "zeta"]);
    expect(snapshot.result).toBeNull();
    // The wrapper calls through unchanged.
    expect(root.prompts).toEqual(["hello"]);
    expect(h.renderCalls).toEqual([]);
  });

  it("reports no-session before any prompt binds a root", async () => {
    const h = harness();
    await h.arm();
    expect(h.snapshot()).toMatchObject({ available: false, unavailable: "no-session", commands: [] });
  });

  it("reports missing-api when the root's command list is unreadable", async () => {
    const h = harness();
    await bound(h, "not a list");
    await h.arm();
    expect(h.snapshot()).toMatchObject({ available: false, unavailable: "missing-api", commands: [] });
  });

  it("binds the root once and never reads a descendant session's commands", async () => {
    const h = harness();
    await bound(h, [SITREP]);
    const descendant = new h.AgentSession([{ name: "child-only", side: true }]);
    await descendant.prompt("subagent work");
    await h.arm();
    expect(h.snapshot().commands).toEqual(["sitrep"]);
  });

  it("reports missing-api when the slash-commands module does not resolve", async () => {
    const h = harness({ module: false });
    await bound(h, [SITREP]);
    await h.arm();
    expect(h.snapshot()).toMatchObject({ available: false, unavailable: "missing-api", commands: [] });
    await h.render({ requestId: "r1", name: "sitrep", args: "" });
    expect(h.snapshot().result).toEqual({
      requestId: "r1",
      ok: false,
      reason: "render-failed",
      message: "omp cannot expand slash commands in this session",
    });
  });

  it("degrades an oversized side set to payload-too-large", async () => {
    const h = harness();
    const commands = Array.from({ length: 300 }, (_, i) => ({ name: "c" + i + "-" + "x".repeat(1000), side: true }));
    await bound(h, commands);
    await h.arm();
    expect(h.snapshot()).toMatchObject({ available: false, unavailable: "payload-too-large", commands: [] });
    // A rendered question that would ride the oversized payload is refused, not truncated.
    await h.render({ requestId: "big", name: commands[0]!.name, args: "now" });
    expect(h.snapshot().result).toEqual({ requestId: "big", ok: false, reason: "too-long", message: null });
  });

  it("increases the revision on every publish and retains the last result", async () => {
    const h = harness();
    await bound(h, [SITREP]);
    await h.arm();
    await h.render({ requestId: "r1", name: "sitrep", args: "x" });
    await h.arm();
    expect(h.statuses.map((s) => s.revision)).toEqual([1, 2, 3]);
    expect(h.statuses[2]!.result).toEqual(h.statuses[1]!.result);
    expect(new Set(h.statuses.map((s) => s.processKey)).size).toBe(1);
  });
});

describe("side-commands bridge render", () => {
  it("renders through omp's renderFileSlashCommand with the args verbatim", async () => {
    const h = harness();
    const entry = { ...SITREP };
    await bound(h, [PLAIN, entry]);
    const args = ' alpha  "beta gamma"\t';
    await h.render({ requestId: "r1", name: "sitrep", args });
    expect(h.renderCalls).toHaveLength(1);
    expect(h.renderCalls[0]!.command).toBe(entry);
    expect(h.renderCalls[0]!.args).toBe(args);
    const snapshot = h.snapshot();
    expect(snapshot.available).toBe(true);
    expect(snapshot.commands).toEqual(["sitrep"]);
    expect(snapshot.result).toEqual({ requestId: "r1", ok: true, question: "Sitrep about " + args });
  });

  it("answers not-side for a command without side: true or an unknown name", async () => {
    const h = harness();
    await bound(h, [SITREP, PLAIN]);
    await h.render({ requestId: "r-plain", name: "plain", args: "" });
    expect(h.snapshot().result).toEqual({ requestId: "r-plain", ok: false, reason: "not-side", message: null });
    await h.render({ requestId: "r-gone", name: "gone", args: "" });
    expect(h.snapshot().result).toEqual({ requestId: "r-gone", ok: false, reason: "not-side", message: null });
    expect(h.renderCalls).toEqual([]);
  });

  it("answers render-failed with the renderer's message when it throws", async () => {
    const h = harness({
      render: () => {
        throw new Error("Handlebars parse error on line 1");
      },
    });
    await bound(h, [SITREP]);
    await h.render({ requestId: "r1", name: "sitrep", args: "x" });
    expect(h.snapshot().result).toEqual({
      requestId: "r1",
      ok: false,
      reason: "render-failed",
      message: "Handlebars parse error on line 1",
    });
  });

  it("caps a thrown renderer message at 1000 characters", async () => {
    const h = harness({
      render: () => {
        throw new Error("e".repeat(5000));
      },
    });
    await bound(h, [SITREP]);
    await h.render({ requestId: "r1", name: "sitrep", args: "x" });
    const result = h.snapshot().result;
    expect(result?.ok).toBe(false);
    expect(result !== null && !result.ok ? result.message : null).toBe("e".repeat(1000));
  });

  it("answers render-failed when the renderer returns no text", async () => {
    const h = harness({ render: () => undefined });
    await bound(h, [SITREP]);
    await h.render({ requestId: "r1", name: "sitrep", args: "x" });
    expect(h.snapshot().result).toEqual({
      requestId: "r1",
      ok: false,
      reason: "render-failed",
      message: "the command rendered no text",
    });
  });

  it("answers empty for a whitespace-only render", async () => {
    const h = harness({ render: () => " \n\t " });
    await bound(h, [SITREP]);
    await h.render({ requestId: "r1", name: "sitrep", args: "" });
    expect(h.snapshot().result).toEqual({ requestId: "r1", ok: false, reason: "empty", message: null });
  });

  it("answers too-long past the side-question limit and accepts the limit itself", async () => {
    const h = harness({ render: (_command, args) => "q".repeat(Number(args)) });
    await bound(h, [SITREP]);
    await h.render({ requestId: "over", name: "sitrep", args: String(BTW_QUESTION_CHAR_LIMIT + 1) });
    expect(h.snapshot().result).toEqual({ requestId: "over", ok: false, reason: "too-long", message: null });
    await h.render({ requestId: "at", name: "sitrep", args: String(BTW_QUESTION_CHAR_LIMIT) });
    expect(h.snapshot().result).toEqual({ requestId: "at", ok: true, question: "q".repeat(BTW_QUESTION_CHAR_LIMIT) });
  });

  it("throws from the handler on a malformed render request and publishes nothing", async () => {
    const h = harness();
    await bound(h, [SITREP]);
    const malformed = [
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "r1", name: "sitrep", args: "", extra: 1 }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "r1", name: "sitrep" }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "", name: "sitrep", args: "" }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "r".repeat(129), name: "sitrep", args: "" }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "r1", name: "", args: "" }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + JSON.stringify({ requestId: "r1", name: "sitrep", args: 1 }),
      SIDE_COMMANDS_RENDER_ARG_PREFIX + "{not json",
    ];
    for (const args of malformed) {
      await expect(h.invoke(args), args).rejects.toThrow("malformed render request");
    }
    await expect(h.invoke("refresh")).rejects.toThrow("unsupported command args");
    expect(h.statuses).toEqual([]);
    expect(h.renderCalls).toEqual([]);
  });
});

describe("side-thinking bridge (#2037)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("advertises supportsSideThinking in the arm snapshot and installs a single wrapper", async () => {
    const h = harness();
    const root = await bound(h, [SITREP]);
    await h.arm();
    expect(h.snapshot().supportsSideThinking).toBe(true);

    await h.armThinking();
    const wrapped = root.runEphemeralTurn;
    await h.armThinking();
    expect(root.runEphemeralTurn).toBe(wrapped);
  });

  it("passes through unchanged unless armed, root, btw, valid key, current session, live signal, and readable settings", async () => {
    const h = harness();
    const root = await bound(h, [SITREP]);
    await h.arm();

    // Not armed for side-thinking yet: original options passed untouched
    const opts0 = { purpose: "btw", key: "btw:rec-1:100" };
    await root.runEphemeralTurn(opts0, "extra");
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(opts0);
    expect(root.ephemeralCalls.at(-1)?.args[1]).toBe("extra");

    await h.armThinking();

    // Non-btw purpose
    const predOpts = { purpose: "prediction", key: "btw:rec-1:100" };
    await root.runEphemeralTurn(predOpts);
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(predOpts);

    // Invalid key (non-numeric epoch)
    const badKeyOpts = { purpose: "btw", key: "btw:rec-1:abc" };
    await root.runEphemeralTurn(badKeyOpts);
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(badKeyOpts);

    // Aborted signal
    const ac = new AbortController();
    ac.abort();
    const abortedOpts = { purpose: "btw", key: "btw:rec-1:100", signal: ac.signal };
    await root.runEphemeralTurn(abortedOpts);
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(abortedOpts);

    // Hidden thinking setting
    root.settings.hideThinkingBlock = true;
    const hiddenOpts = { purpose: "btw", key: "btw:rec-1:100" };
    await root.runEphemeralTurn(hiddenOpts);
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(hiddenOpts);
    root.settings.hideThinkingBlock = false;

    // Missing/unreadable setting
    delete root.settings.proseOnlyThinking;
    const unreadableOpts = { purpose: "btw", key: "btw:rec-1:100" };
    await root.runEphemeralTurn(unreadableOpts);
    expect(root.ephemeralCalls.at(-1)?.args[0]).toBe(unreadableOpts);
    root.settings.proseOnlyThinking = true;

    // Child session receiver (this !== rootSession)
    const child = new h.AgentSession([SITREP]);
    const childOpts = { purpose: "btw", key: "btw:rec-1:100" };
    await root.runEphemeralTurn.call(child, childOpts);
    expect(child.ephemeralCalls.at(-1)?.args[0]).toBe(childOpts);

    expect(h.thinkingEvents).toEqual([]);
  });

  it("preserves receiver, shallow options copy, original callback, return value, and errors", async () => {
    const h = harness();
    const root = await bound(h, [SITREP]);
    await h.armThinking();

    const seenByOriginal: string[] = [];
    const origOpts = {
      purpose: "btw",
      key: "btw:rec-1:100",
      onThinkingDelta: (delta: string) => seenByOriginal.push(delta),
    };
    root.ephemeralImpl = (opts: unknown, extra: unknown) => {
      expect(opts).not.toBe(origOpts);
      expect(extra).toBe("tail");
      (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta("Thinking...");
      return Promise.resolve("answer-42");
    };

    const result = await root.runEphemeralTurn(origOpts, "tail");
    expect(result).toBe("answer-42");
    expect(seenByOriginal).toEqual(["Thinking..."]);
    expect(origOpts.onThinkingDelta).toBeTypeOf("function");
    expect(h.thinkingEvents[0]).toEqual({
      sessionId: "sess-1",
      recordId: "rec-1",
      turnSerial: 1,
      seq: 1,
      text: "Thinking...",
      expanded: false,
      truncated: false,
    });
    expect(h.thinkingEvents.at(-1)).toBeUndefined();

    // Propagates rejection unchanged and clears status
    root.ephemeralImpl = () => Promise.reject(new Error("boom"));
    await expect(root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-2:101" })).rejects.toThrow("boom");
  });

  it("formats thinking display in prose vs raw mode, re-evaluates split lines, and never leaks concealed code", async () => {
    vi.useFakeTimers();
    const h = harness();
    const root = await bound(h, [SITREP]);
    await h.armThinking();

    // Prose mode: strips comments, folds fenced blocks to ellipsis, omits bare placeholder, re-evaluates partial line
    root.settings.proseOnlyThinking = true;
    root.settings.expandThinkingBlocks = true;
    root.ephemeralImpl = async (opts: unknown) => {
      const emit = (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta;
      emit("/");
      vi.advanceTimersByTime(60);
      emit("/ comment noise\nChecking file:\n```ts\nconst secret = 1;");
      vi.advanceTimersByTime(60);
      emit("\n```\nDone.");
      return "ok";
    };

    await root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-prose:200" });
    const snapshots = h.thinkingEvents.filter((e): e is SideThinkingSnapshot => e !== undefined);
    // Never leaked secret code while fence was open
    for (const s of snapshots) {
      expect(s.text).not.toContain("const secret = 1;");
      expect(s.expanded).toBe(true);
    }
    expect(snapshots.at(-1)?.text).toBe("Checking file:\n…\nDone.");

    // Raw mode: preserves fenced code and comments inside fences
    h.thinkingEvents.length = 0;
    root.settings.proseOnlyThinking = false;
    root.ephemeralImpl = async (opts: unknown) => {
      const emit = (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta;
      emit("// outside comment\n```ts\n// inside comment\nconst x = 1;\n```");
      return "ok";
    };
    await root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-raw:201" });
    const rawSnap = h.thinkingEvents.find((e): e is SideThinkingSnapshot => e !== undefined);
    expect(rawSnap?.text).toBe("```ts\n// inside comment\nconst x = 1;\n```");
  });

  it("coalesces updates at 50 ms, flushes final pending display on settlement, and bounds to 64 KiB", async () => {
    vi.useFakeTimers();
    const h = harness();
    const root = await bound(h, [SITREP]);
    await h.armThinking();

    root.ephemeralImpl = async (opts: unknown) => {
      const emit = (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta;
      emit("a");
      emit("b");
      emit("c");
      // Only 1 immediate publish; b and c are coalesced
      expect(h.thinkingEvents).toHaveLength(1);
      expect(h.thinkingEvents[0]?.text).toBe("a");
      return "done";
    };

    await root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-coal:300" });
    // Final pending display flushed before clear
    expect(h.thinkingEvents).toHaveLength(3);
    expect(h.thinkingEvents[1]?.text).toBe("abc");
    expect(h.thinkingEvents[2]).toBeUndefined();

    // 64 KiB UTF-8 truncation
    h.thinkingEvents.length = 0;
    root.ephemeralImpl = async (opts: unknown) => {
      const emit = (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta;
      emit("x".repeat(SIDE_THINKING_BYTE_LIMIT + 500));
      emit("ignored-after-cap");
      return "done";
    };
    await root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-cap:301" });
    const capped = h.thinkingEvents.find((e): e is SideThinkingSnapshot => e !== undefined);
    expect(capped?.truncated).toBe(true);
    expect(capped?.text.length).toBe(SIDE_THINKING_BYTE_LIMIT);
    expect(capped?.text).not.toContain("ignored-after-cap");
  });

  it("never fails the answer on publication error and clears status on abort or dispose", async () => {
    const h = harness({ throwOnThinkingStatus: true });
    const root = await bound(h, [SITREP]);
    await h.armThinking();
    root.ephemeralImpl = async (opts: unknown) => {
      (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta("hello");
      return "still-succeeded";
    };
    await expect(root.runEphemeralTurn({ purpose: "btw", key: "btw:rec-err:400" })).resolves.toBe(
      "still-succeeded",
    );

    // Abort clears status
    const h2 = harness();
    const root2 = await bound(h2, [SITREP]);
    await h2.armThinking();
    const ac = new AbortController();
    let resolveTurn!: (v: string) => void;
    root2.ephemeralImpl = (opts: unknown) => {
      (opts as { onThinkingDelta: (d: string) => void }).onThinkingDelta("working");
      return new Promise<string>((r) => {
        resolveTurn = r;
      });
    };
    const pending = root2.runEphemeralTurn({ purpose: "btw", key: "btw:rec-abort:401", signal: ac.signal });
    expect(h2.thinkingEvents[0]?.text).toBe("working");
    ac.abort();
    expect(h2.thinkingEvents.at(-1)).toBeUndefined();
    resolveTurn("aborted");
    await pending;

    // Dispose clears status
    root2.dispose();
    expect(h2.thinkingEvents.at(-1)).toBeUndefined();
  });
});

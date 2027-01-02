import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COUNCIL_AGENT,
  COUNCIL_COMMAND,
  COUNCIL_LAUNCH_META_VERSION,
  COUNCIL_LAUNCH_TYPE,
  COUNCIL_PR_USAGE,
  COUNCIL_RESERVED_REASON,
  COUNCIL_TOOL,
  COUNCIL_USAGE,
  parseCouncilLaunchMeta,
} from "./council";
import { resolveCouncilRoster, type CouncilDocument, type CouncilRosterResult } from "./council-config";
import { councilExtensionPath, writeCouncilExtension } from "./council-extension";
import { createCouncilRosterSnapshot, councilRosterSnapshotPath, writeCouncilRosterSnapshot, type CouncilBridgeState } from "./council-roster-snapshot";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";

const nodeRequire = module.createRequire(import.meta.url);
const dirs: string[] = [];

afterEach(() => {
  // A git child spawned in the temp repo can still hold it as its cwd when the
  // test returns (an already-aborted signal makes execFile reject before git
  // exits), and Windows then refuses the removal with EBUSY even though every
  // assertion passed. git.test.ts and worktree.test.ts ride out the same lock;
  // this harness matches them (issue #948).
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

type TextResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

interface ToolDefinition {
  name: string;
  loadMode?: "essential" | "discoverable";
  description: string;
  execute: (
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: Record<string, unknown> | undefined,
  ) => Promise<TextResult>;
}

type Veto = { block: true; reason: string };
type HookCtx = { agent?: { kind?: string } };

interface Harness {
  dir: string;
  commands: Map<string, (args: string, ctx: Record<string, unknown>) => Promise<void>>;
  tool: ToolDefinition;
  sends: Array<{ message: Record<string, unknown>; options: Record<string, unknown> }>;
  emitApprovalRequested: (
    event: {
      approvalId?: string;
      sessionId?: string;
      toolName?: string;
      toolCallId?: string;
      input?: unknown;
      masked?: boolean;
      answerable?: boolean;
    },
    ctx?: HookCtx,
  ) => void;
  emitApprovalResolved: (
    event: {
      approvalId?: string;
      sessionId?: string;
      toolName?: string;
      toolCallId?: string;
      approved?: boolean;
    },
    ctx?: HookCtx,
  ) => void;
  emitFinal: (
    event: { toolName: string; toolCallId: string; parentToolCallId?: string; input: unknown; masked?: boolean; approvalId?: string },
    ctx?: HookCtx,
  ) => Veto | undefined;
  emitResult: (
    event: { toolName: string; toolCallId: string; parentToolCallId?: string; input?: unknown; isError?: boolean },
    ctx?: HookCtx,
  ) => void;
  emitSpawn: (event: { agent?: string; invocationKind?: string; parentToolCallId?: string; itemIndex?: number }, ctx?: HookCtx) => Veto | undefined;
  emitLifecycle: (event: "session_switch" | "session_branch" | "session_tree" | "session_shutdown") => void;
}

function harness(
  options: {
    sendThrows?: boolean;
    withoutSend?: boolean;
    withoutFinalHook?: boolean;
    state?: CouncilBridgeState;
    toolCommands?: boolean;
  } = {},
  council: CouncilRosterResult = DEFAULT_COUNCIL,
): Harness {
  const dir = tempDir("omp-ui-council-ext-");
  const state: CouncilBridgeState = options.state ?? { status: "ready", snapshot: createCouncilRosterSnapshot(council) };
  writeCouncilExtension(dir, state);
  const file = councilExtensionPath(dir);
  typecheckGeneratedExtension(file);
  const source = fs.readFileSync(file, "utf8");
  const outputText = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", "require", outputText)(loaded, loaded.exports, nodeRequire);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated council extension has no default factory");

  const sends: Harness["sends"] = [];
  const commands = new Map<string, (args: string, ctx: Record<string, unknown>) => Promise<void>>();
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  let tool: ToolDefinition | null = null;
  const z: unknown = new Proxy(() => z, { get: () => z, apply: () => z });

  factory({
    cwd: process.cwd(),
    ...(options.withoutFinalHook === true ? {} : { supportsFinalToolCall: true as const }),
    ...(options.toolCommands === true
      ? { pi: { AgentSession: { prototype: { getMountedToolCommandNames: () => [] } } } }
      : {}),
    zod: { object: () => z, string: () => z, boolean: () => z },
    on: (event: string, handler: (...args: unknown[]) => unknown) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    registerCommand: (name: string, opts: { handler: (args: string, ctx: Record<string, unknown>) => Promise<void> }) => {
      commands.set(name, opts.handler);
    },
    registerTool: (def: ToolDefinition) => {
      tool = def;
    },
    sendMessage: options.withoutSend
      ? undefined
      : async (message: Record<string, unknown>, opts: Record<string, unknown>): Promise<void> => {
          if (options.sendThrows) throw new Error("send exploded");
          sends.push({ message, options: opts });
        },
  });
  if (tool === null) throw new Error("generated council extension registered no tool");
  const runFirst = (event: string, ...args: unknown[]): Veto | undefined => {
    for (const fn of handlers.get(event) ?? []) {
      const res = fn(...args) as Veto | undefined;
      if (res !== undefined) return res;
    }
    return undefined;
  };
  return {
    dir,
    commands,
    tool,
    sends,
    emitApprovalRequested: (event, ctx = { agent: { kind: "main" } }) => {
      for (const fn of handlers.get("tool_approval_requested") ?? []) fn(event, ctx);
    },
    emitApprovalResolved: (event, ctx = { agent: { kind: "main" } }) => {
      for (const fn of handlers.get("tool_approval_resolved") ?? []) fn(event, ctx);
    },
    emitFinal: (event, ctx = { agent: { kind: "main" } }) => runFirst("tool_call_final", event, ctx),
    emitResult: (event, ctx = { agent: { kind: "main" } }) => {
      for (const fn of handlers.get("tool_result") ?? []) fn(event, ctx);
    },
    emitSpawn: (event, ctx = { agent: { kind: "main" } }) => runFirst("before_subagent_spawn", event, ctx),
    emitLifecycle: (event) => {
      for (const fn of handlers.get(event) ?? []) fn();
    },
  };
}

const DEFAULT_COUNCIL: CouncilRosterResult = {
  instructions: "find bugs",
  members: [{ name: "sec", model: "vllm/gemma-4-31b-it", instructions: null, enabled: true }],
  trial: null,
  configWarnings: [],
};

const GIT_ID = ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"];

function git(repo: string, ...args: string[]): string {
  return childProcess.execFileSync("git", [...GIT_ID, "-C", repo, ...args], { encoding: "utf8" }).trim();
}

function commitFile(repo: string, name: string, content: string): string {
  fs.writeFileSync(path.join(repo, name), content);
  git(repo, "add", name);
  git(repo, "commit", "-q", "-m", `add ${name}`);
  return git(repo, "rev-parse", "HEAD");
}

/** A repo on branch `work` (not a base candidate) with one root commit. */
function makeRepo(): string {
  const repo = path.join(tempDir("omp-ui-council-repo-"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  childProcess.execFileSync("git", ["init", "-q", "-b", "work", repo]);
  commitFile(repo, "f.txt", "hello\n");
  return repo;
}

/** Adds a bare `origin`, pushes `work`, and tracks origin/work from `work`. */
function addOrigin(repo: string): void {
  const origin = path.join(path.dirname(repo), "origin.git");
  childProcess.execFileSync("git", ["init", "-q", "--bare", origin]);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "work");
}

async function runCommand(h: Harness, args: string, cwd: string): Promise<{ text: string; level: string }> {
  const notes: Array<{ text: string; level: string }> = [];
  await h.commands.get(COUNCIL_COMMAND)!(args, {
    cwd,
    agent: { kind: "main" },
    ui: { notify: (text: string, level: string) => notes.push({ text, level }) },
  });
  expect(notes).toHaveLength(1);
  return notes[0]!;
}

function runTool(h: Harness, params: Record<string, unknown>, cwd: string, signal?: AbortSignal): Promise<TextResult> {
  return h.tool.execute("id", params, signal, undefined, { cwd, agent: { kind: "main" } });
}

/** A review-mode tool call; `target` undefined reviews local changes. */
function runReview(h: Harness, target: unknown, cwd: string, signal?: AbortSignal): Promise<TextResult> {
  return runTool(h, target === undefined ? { review: true } : { review: true, target }, cwd, signal);
}

function launchPrompt(h: Harness): string {
  expect(h.sends).toHaveLength(1);
  return String(h.sends[0]!.message.content);
}

/** Every fenced batch JSON block the launch prompt carries, backreference-matched, in order. */
function batchJsons(h: Harness): Array<{ context: string; tasks: Array<Record<string, unknown>> }> {
  const content = launchPrompt(h);
  const blocks = [...content.matchAll(/(`{3,})json\n([\s\S]*?)\n\1/g)];
  if (blocks.length === 0) throw new Error("no fenced batch JSON in:\n" + content);
  return blocks.map((match) => JSON.parse(match[2]!) as { context: string; tasks: Array<Record<string, unknown>> });
}

/** The first fenced batch JSON the launch prompt carries = the council batch. */
function batchJson(h: Harness): { context: string; tasks: Array<Record<string, unknown>> } {
  return batchJsons(h)[0]!;
}

function brief(h: Harness): string {
  return String(batchJson(h).tasks[0]!.task);
}

const emptyTree = (repo: string): string =>
  childProcess.execFileSync("git", ["-C", repo, "hash-object", "-t", "tree", "--stdin"], { input: "", encoding: "utf8" }).trim();

describe("generated council extension", () => {
  describe("ask", () => {
    it("launches one batch of council-agent items carrying each member's model and the request", async () => {
      const cwd = tempDir("omp-ui-council-ask-"); // ask mode needs no git checkout
      const h = harness({}, {
        instructions: null,
        members: [
          { name: "sol", model: "openai/gpt-6-sol", instructions: "Think about cost.", enabled: true },
          { name: "opus", model: "anthropic/claude-opus-5.5", instructions: null, enabled: true },
        ],
        trial: null,
        configWarnings: [],
      });
      const note = await runCommand(h, "is the cache invalidation safe?", cwd);
      expect(note).toEqual({
        text:
          "Asked 2 council member(s) on (ask). Do not launch the members yourself. The launch instructions " +
          "arrive as a message on your next turn; follow that message exactly once, then " +
          "wait for the answers to arrive as background results.",
        level: "info",
      });
      const send = h.sends[0]!;
      expect(send.options).toEqual({ deliverAs: "nextTurn", triggerTurn: true });
      expect(send.message.customType).toBe(COUNCIL_LAUNCH_TYPE);
      expect(send.message.display).toBe(false);
      const json = batchJson(h);
      expect(json.context).toMatch(/^omp-ui council \(\/council\)\. Answer the request independently/);
      expect(json.tasks.map((t) => [t.name, t.agent, t.model])).toEqual([
        ["council-sol", COUNCIL_AGENT, "openai/gpt-6-sol"],
        ["council-opus", COUNCIL_AGENT, "anthropic/claude-opus-5.5"],
      ]);
      for (const task of json.tasks) {
        expect(typeof task.solutionSpace).toBe("string");
        expect(String(task.solutionSpace)).not.toBe("");
        expect(String(task.task)).toMatch(/\n\n## Request\nis the cache invalidation safe\?$/);
        expect(String(task.task)).toContain("POSITION:");
      }
      expect(String(json.tasks[0]!.task)).toContain("Think about cost.");
      const prompt = launchPrompt(h);
      expect(prompt).toContain("sol (openai/gpt-6-sol), opus (anthropic/claude-opus-5.5)");
      expect(prompt).toContain("are already running, a council wave is already underway");
      expect(prompt).toContain("do not call the `task` tool at all");
      expect(prompt.indexOf("do not call the `task` tool at all")).toBeLessThan(
        prompt.indexOf("Call the `task` tool exactly once"));
      expect(prompt).toContain("Do not edit files or post anywhere because of this message.");
      expect(prompt).not.toContain("SCORE");
      expect(prompt).not.toMatch(/trial/i);
    });

    it("a trial member rides a second batch after the council batch, blind and uncounted", async () => {
      const cwd = tempDir("omp-ui-council-ask-");
      const h = harness({}, {
        instructions: null,
        members: [
          { name: "sol", model: "openai/gpt-6-sol", instructions: "Think about cost.", enabled: true },
          { name: "opus", model: "anthropic/claude-opus-5.5", instructions: null, enabled: true },
        ],
        trial: { name: "nova", model: "litellm/nova", instructions: "Prefer boring designs.", enabled: true },
        configWarnings: [],
      });
      const note = await runCommand(h, "which queue fits?", cwd);
      expect(note.text.startsWith("Asked 2 council member(s) and trial member nova on (ask).")).toBe(true);
      const blocks = batchJsons(h);
      expect(blocks).toHaveLength(2);
      const council = blocks[0]!;
      expect(council.tasks.map((t) => [t.name, t.agent, t.model])).toEqual([
        ["council-sol", COUNCIL_AGENT, "openai/gpt-6-sol"],
        ["council-opus", COUNCIL_AGENT, "anthropic/claude-opus-5.5"],
      ]);
      expect(blocks[1]!.tasks).toHaveLength(1);
      const trialTask = blocks[1]!.tasks[0]!;
      expect([trialTask.name, trialTask.agent, trialTask.model]).toEqual(["council-nova", COUNCIL_AGENT, "litellm/nova"]);
      expect(blocks[1]!.context).toBe(council.context);
      expect(String(trialTask.task)).toContain("Prefer boring designs.");
      expect(String(trialTask.task)).toMatch(/\n\n## Request\nwhich queue fits\?$/);
      expect(String(trialTask.task)).not.toMatch(/trial/i);
      const prompt = launchPrompt(h);
      expect(prompt).toContain("It is not a council member");
      expect(prompt.indexOf("do not call the `task` tool at all")).toBeLessThan(
        prompt.indexOf("Call the `task` tool once with the council batch arguments"));
      expect(prompt).toContain('"Trial model" section');
      expect(prompt).toContain("trial-only, not acted on");
      expect(prompt).toContain("Never wait for the trial member");
    });

    it("the tool asks with a trimmed request and the council's shared instructions as context", async () => {
      const h = harness();
      const cwd = tempDir("omp-ui-council-ask-");
      const result = await runTool(h, { request: "  which queue fits?  " }, cwd);
      expect(result.isError).toBeUndefined();
      const json = batchJson(h);
      const launchId = parseCouncilLaunchMeta(h.sends[0]!.message.details)!.launchId;
      expect(json.context).toBe(`omp-ui council (/council). find bugs\nCouncil launch: ${launchId}`);
      expect(String(json.tasks[0]!.task)).toMatch(/\n\n## Request\nwhich queue fits\?$/);
    });

    it("a same-intent relaunch inside the window queues no second launch message", async () => {
      const cwd = tempDir("omp-ui-council-ask-");
      const h = harness();
      const first = await runTool(h, { request: "which queue?" }, cwd);
      expect(first.isError).toBeUndefined();
      expect(first.content[0]!.text).toMatch(/^Asked /);
      const second = await runTool(h, { request: "which queue?" }, cwd);
      expect(second.isError).toBeUndefined();
      expect(second.content[0]!.text).toContain("already queued");
      expect(h.sends).toHaveLength(1);
      const third = await runTool(h, { request: "which cache?" }, cwd);
      expect(third.content[0]!.text).toMatch(/^Asked /);
      expect(h.sends).toHaveLength(2);
    });
  });

  describe("review", () => {
    it("launches council-agent items on the resolved diff, scored per member", async () => {
      const h = harness();
      const repo = makeRepo();
      const result = await runReview(h, { kind: "commit", value: "HEAD" }, repo);
      expect(result.isError).toBeUndefined();
      expect(result.content[0]!.text).toMatch(/^Asked 1 council member\(s\) on HEAD\. /);
      const json = batchJson(h);
      const launchId = parseCouncilLaunchMeta(h.sends[0]!.message.details)!.launchId;
      expect(json.context).toBe(`omp-ui council review (/council review). find bugs\nCouncil launch: ${launchId}`);
      expect(json.tasks.map((t) => [t.name, t.agent, t.model])).toEqual([
        ["council-sec", COUNCIL_AGENT, "vllm/gemma-4-31b-it"],
      ]);
      expect(String(json.tasks[0]!.solutionSpace)).not.toBe("");
      const text = brief(h);
      expect(text).toContain("SCORE: <0-10>/10");
      expect(text).toContain(`## Diff target\nReview commit ${git(repo, "rev-parse", "HEAD")} (\`HEAD\`)`);
      expect(text).not.toContain("## Request");
      expect(launchPrompt(h)).toContain(`call ${COUNCIL_TOOL} with review: true for a fresh round`);
    });

    it("a review round adds the trial batch and keeps the members' stopping rule council-only", async () => {
      const repo = makeRepo();
      const h = harness({}, {
        instructions: null,
        members: [{ name: "sec", model: "vllm/gemma-4-31b-it", instructions: null, enabled: true }],
        trial: { name: "nova", model: "litellm/nova", instructions: null, enabled: true },
        configWarnings: [],
      });
      const result = await runReview(h, { kind: "commit", value: "HEAD" }, repo);
      expect(result.isError).toBeUndefined();
      const blocks = batchJsons(h);
      expect(blocks).toHaveLength(2);
      expect(blocks[1]!.tasks).toHaveLength(1);
      const trialTask = blocks[1]!.tasks[0]!;
      expect([trialTask.name, trialTask.agent, trialTask.model]).toEqual(["council-nova", COUNCIL_AGENT, "litellm/nova"]);
      expect(blocks[1]!.context).toBe(blocks[0]!.context);
      expect(String(trialTask.task)).toContain("SCORE: <0-10>/10");
      expect(String(trialTask.task)).not.toMatch(/trial/i);
      const prompt = launchPrompt(h);
      expect(prompt).toContain("Stop when no council member reports a blocker or major finding");
      expect(prompt).toContain("in the last row, labelled (trial)");
    });

    it("a review request rides as extra focus after the diff target", async () => {
      const h = harness();
      const repo = makeRepo();
      await runTool(h, { review: true, request: " auth paths ", target: { kind: "commit", value: "HEAD" } }, repo);
      expect(brief(h)).toMatch(/## Diff target\n[\s\S]*\n\n## Focus\nauth paths$/);
    });

    it("launches exactly the members a resolved council holds, and its warnings ride the status", async () => {
      const repo = makeRepo();
      const doc: CouncilDocument = {
        instructions: "Top line\nsecond",
        members: [
          { name: "a", model: "x/y:high", instructions: "Line one\nLine two", enabled: true },
          { name: "no-model", model: null, instructions: null, enabled: true },
          { name: "off", model: "x/off", instructions: null, enabled: false },
          { name: "c", model: "p/q", instructions: null, enabled: true },
          { name: "d", model: "r/s", instructions: null, enabled: true },
          { name: "e", model: "t/u", instructions: null, enabled: true },
        ],
      };
      const h = harness({}, resolveCouncilRoster("project", { global: null, project: doc }));
      const note = await runCommand(h, "review HEAD", repo);
      expect(note.level).toBe("warning");
      expect(note.text).toMatch(/Config warnings: .*no model — skipped.*more than 3 members — skipped/);
      const json = batchJson(h);
      expect(json.tasks.map((t) => [t.name, t.model])).toEqual([
        ["council-a", "x/y:high"],
        ["council-c", "p/q"],
        ["council-d", "r/s"],
      ]);
      expect(String(json.tasks[0]!.task)).toContain("Line one\nLine two");
      expect(json.context).toContain("Top line\nsecond");
    });
  });

  it("an empty council refuses with the Council settings sentence and launches nothing", async () => {
    const cwd = tempDir("omp-ui-council-empty-");
    const h = harness({}, { instructions: null, members: [], trial: null, configWarnings: ['member "x": no model — skipped'] });
    const note = await runCommand(h, "hello", cwd);
    expect(note).toEqual({
      text:
        "This session started without council members. Configure Settings → Council, then relaunch the session. " +
        'No council was launched. Config warnings: member "x": no model — skipped',
      level: "error",
    });
    const result = await runTool(h, { request: "hello" }, cwd);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(note.text);
    const plan = await runTool(h, { plan: "local://a-plan.md" }, cwd);
    expect(plan).toEqual({ content: [{ type: "text", text: note.text }], isError: true });
    expect(h.sends).toHaveLength(0);
  });

  describe("plan", () => {
    it("launches a plan review of the named artifact without git", async () => {
      const h = harness();
      const cwd = tempDir("omp-ui-council-plan-"); // not a git checkout
      const result = await runTool(h, { plan: "local://auth-plan.html" }, cwd);
      expect(result.isError).toBeUndefined();
      expect(result.content[0]!.text.startsWith("Asked 1 council member(s) on local://auth-plan.html.")).toBe(true);
      expect(batchJson(h).context.startsWith("omp-ui council plan review. find bugs")).toBe(true);
      const text = brief(h);
      expect(text).toContain("omp-ui council plan review");
      expect(text.endsWith("\n\n## Plan under review\nlocal://auth-plan.html")).toBe(true);
      const prompt = launchPrompt(h);
      expect(prompt).toContain("The user sent the plan at `local://auth-plan.html` to the council");
      expect(prompt).toContain("call the `wait` tool until every member has answered");
      expect(prompt).toContain("write `auth` as plain text to xd://propose");
      expect(prompt).not.toContain("SCORE");
      expect(prompt).not.toContain("stop and wait");
    });

    it("names the propose command instead of the xd:// device on an omp 19.1 harness", async () => {
      const h = harness({ toolCommands: true });
      const cwd = tempDir("omp-ui-council-plan-");
      const result = await runTool(h, { plan: "local://auth-plan.html" }, cwd);
      expect(result.isError).toBeUndefined();
      const prompt = launchPrompt(h);
      expect(prompt).toContain("run `propose auth` with the bash tool");
      expect(prompt).not.toContain("xd://propose");
    });

    it("with a trial member, the plan review adds the trial batch and waits with the wait tool", async () => {
      const h = harness({}, { ...DEFAULT_COUNCIL, trial: { name: "nova", model: "litellm/nova", instructions: null, enabled: true } });
      const cwd = tempDir("omp-ui-council-plan-");
      const result = await runTool(h, { plan: "local://auth-plan.md" }, cwd);
      expect(result.isError).toBeUndefined();
      expect(batchJsons(h)).toHaveLength(2);
      const prompt = launchPrompt(h);
      expect(prompt).toContain("Then call the `wait` tool until every council member has answered.");
      expect(prompt).toContain("If no council member reports a blocker or major finding");
    });

    it("the tool refuses malformed plan calls before launching anything", async () => {
      const h = harness();
      const cwd = tempDir("omp-ui-council-plan-");
      const mustBe = "plan must be a local://<slug>-plan.md or local://<slug>-plan.html path";
      const combined = "plan cannot be combined with request, review, or target";
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ plan: "x" }, mustBe],
        [{ plan: "" }, mustBe],
        [{ plan: 3 }, mustBe],
        [{ plan: "local://a/b-plan.md" }, mustBe],
        [{ plan: "local://a-plan.md", review: true }, combined],
        [{ plan: "local://a-plan.md", request: "x" }, combined],
        [{ plan: "local://a-plan.md", target: { kind: "local" } }, combined],
      ];
      for (const [params, message] of cases) {
        expect(await runTool(h, params, cwd)).toEqual({ content: [{ type: "text", text: message }], isError: true });
      }
      expect(h.sends).toHaveLength(0);
    });
  });

  describe("command arguments", () => {
    it("malformed arguments refuse with their usage line", async () => {
      const h = harness();
      const repo = makeRepo();
      const table: Array<[string, string]> = [
        ["", COUNCIL_USAGE],
        ["   ", COUNCIL_USAGE],
        ["review pr", "usage: /council review pr <number>"],
        ["review pr 0", COUNCIL_PR_USAGE],
        ["review pr x", COUNCIL_PR_USAGE],
        ["review pr 5 6", COUNCIL_PR_USAGE],
        ["review a|b", COUNCIL_USAGE],
        ["review work...feature", COUNCIL_USAGE],
      ];
      for (const [args, usage] of table) {
        expect(await runCommand(h, args, repo)).toEqual({ text: usage, level: "error" });
      }
      expect(h.sends).toHaveLength(0);
    });

    it("review followed by more than one word is a request", async () => {
      const h = harness();
      const cwd = tempDir("omp-ui-council-ask-");
      const note = await runCommand(h, "review the auth design", cwd);
      expect(note.text).toMatch(/^Asked 1 council member\(s\) on \(ask\)\./);
      expect(brief(h)).toMatch(/\n\n## Request\nreview the auth design$/);
    });

    it("bare review reviews local changes", async () => {
      const h = harness();
      const repo = makeRepo();
      const note = await runCommand(h, "review", repo);
      expect(note.text).toMatch(/^Asked 1 council member\(s\) on local changes\./);
      expect(brief(h)).toContain(`the base is the empty tree ${emptyTree(repo)}`);
    });

    it("shell-shaped review targets never reach git", async () => {
      const h = harness();
      const repo = makeRepo();
      for (const bad of ["`x`", "a|b", "a&&b", "-x", "..", "a..b..c"]) {
        const note = await runCommand(h, `review ${bad}`, repo);
        expect(note).toEqual({ text: COUNCIL_USAGE, level: "error" });
      }
      expect(h.sends).toHaveLength(0);
    });
  });

  it("the tool validates request, review, and target before launching anything", async () => {
    const h = harness();
    const repo = makeRepo();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{}, "request is required unless review is true"],
      [{ request: "   " }, "request is required unless review is true"],
      [{ review: false, request: null }, "request is required unless review is true"],
      [{ request: "x", target: { kind: "pr", value: "1" } }, "target applies only with review: true"],
      [{ review: null, request: "x", target: { kind: "local" } }, "target applies only with review: true"],
      [{ review: true, target: { kind: "branch", value: "x" } }, "target.kind must be local, commit, or pr"],
      [{ review: true, target: { kind: "local", value: "x" } }, "a local target carries no value"],
      [{ review: true, target: { kind: "pr" } }, "target.value is required for pr"],
      [{ review: true, target: { kind: "pr", value: "0" } }, "target.value must be a positive pull request number"],
      [{ review: true, target: { kind: "commit", value: "a b" } }, "target.value must be a ref, sha, or <from>..<to> range"],
    ];
    for (const [params, message] of cases) {
      expect(await runTool(h, params, repo)).toEqual({ content: [{ type: "text", text: message }], isError: true });
    }
    expect(h.sends).toHaveLength(0);
  });

  describe("range", () => {
    function featureRepo(): { repo: string; work: string; feature: string } {
      const repo = makeRepo();
      const work = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "-q", "-b", "feature");
      commitFile(repo, "g1.txt", "one\n");
      const feature = commitFile(repo, "g2.txt", "two\n");
      git(repo, "checkout", "-q", "work");
      return { repo, work, feature };
    }

    it("hands members a three-dot diff that git runs", async () => {
      const h = harness();
      const { repo, work, feature } = featureRepo();
      const result = await runReview(h, { kind: "commit", value: "work..feature" }, repo);
      expect(result.isError).toBeUndefined();
      const text = brief(h);
      expect(text).toContain(`git diff ${work}...${feature}`);
      const range = /`git diff ([0-9a-f]+\.\.\.[0-9a-f]+)`/.exec(text)![1]!;
      const names = childProcess.execFileSync("git", ["-C", repo, "diff", "--name-only", range], { encoding: "utf8" });
      expect(names.split("\n")).toEqual(expect.arrayContaining(["g1.txt", "g2.txt"]));
    });

    it("refuses empty and unknown ranges", async () => {
      const h = harness();
      const { repo } = featureRepo();
      const backwards = await runReview(h, { kind: "commit", value: "feature..work" }, repo);
      expect(backwards.content[0]!.text).toMatch(/carries no commits/);
      const unknown = await runReview(h, { kind: "commit", value: "work..nope" }, repo);
      expect(unknown.content[0]!.text).toMatch(/Not a commit in this repository: nope/);
      const command = await runCommand(h, "review feature..work", repo);
      expect(command).toEqual({ text: "Nothing to review: feature..work carries no commits.", level: "error" });
      expect(h.sends).toHaveLength(0);
    });
  });

  describe("local base", () => {
    it("diffs the upstream merge-base against the working tree", async () => {
      const h = harness();
      const repo = makeRepo();
      addOrigin(repo);
      const base = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "-q", "-b", "topic");
      git(repo, "branch", "-q", "--set-upstream-to=origin/work", "topic");
      commitFile(repo, "h.txt", "new\n");
      fs.writeFileSync(path.join(repo, "f.txt"), "edited\n");
      const result = await runReview(h, undefined, repo);
      expect(result.content[0]!.text).toMatch(/^Asked 1 council member\(s\) on local changes\./);
      const text = brief(h);
      expect(text).toContain("the merge-base of HEAD and origin/work");
      expect(/The base is commit ([0-9a-f]+)/.exec(text)![1]).toBe(base);
      expect(git(repo, "diff", "--name-only", base).split("\n")).toEqual(expect.arrayContaining(["f.txt", "h.txt"]));
    });

    it("an upstream with no shared history falls back to HEAD's parent", async () => {
      const h = harness();
      const repo = makeRepo();
      const unrelated = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "-q", "--orphan", "lone");
      git(repo, "rm", "-rqf", ".");
      const parent = commitFile(repo, "o1.txt", "one\n");
      commitFile(repo, "o2.txt", "two\n");
      git(repo, "branch", "-q", "--set-upstream-to=work", "lone");
      await runReview(h, undefined, repo);
      const text = brief(h);
      expect(text).toContain(`the base is HEAD's parent ${parent}`);
      expect(text).not.toContain(unrelated);
    });

    it("a root commit diffs against the empty tree, staged work included", async () => {
      const h = harness();
      const repo = makeRepo();
      fs.writeFileSync(path.join(repo, "s.txt"), "staged\n");
      git(repo, "add", "s.txt");
      await runReview(h, undefined, repo);
      expect(brief(h)).toContain(`the base is the empty tree ${emptyTree(repo)}`);
    });

    it("a clean tree at the upstream tip has nothing to review; an untracked file does", async () => {
      const h = harness();
      const repo = makeRepo();
      addOrigin(repo);
      const clean = await runReview(h, undefined, repo);
      expect(clean.isError).toBe(true);
      expect(clean.content[0]!.text).toMatch(/^Nothing to review: no changes against the merge-base with origin\/work/);
      expect(h.sends).toHaveLength(0);
      fs.writeFileSync(path.join(repo, "u.txt"), "untracked\n");
      const untracked = await runReview(h, undefined, repo);
      expect(untracked.isError).toBeUndefined();
      expect(h.sends).toHaveLength(1);
    });
  });

  it.skipIf(process.platform === "win32")("review pr asks gh once, read-only, and refuses on a gh failure", async () => {
    const h = harness();
    const repo = makeRepo();
    const bin = tempDir("omp-ui-council-gh-");
    const gh = path.join(bin, "gh");
    const head = "a".repeat(40);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ""}`;
    try {
      fs.writeFileSync(gh, `#!/bin/sh\necho '{"headRefOid":"${head}","baseRefName":"main"}'\n`, { mode: 0o755 });
      const ok = await runCommand(h, "review pr 5", repo);
      expect(ok.level).toBe("info");
      expect(ok.text).toMatch(/^Asked 1 council member\(s\) on pull request #5\./);
      const text = brief(h);
      expect(text).toContain(`pull request #5 (head ${head} into main)`);
      expect(text).not.toContain("git fetch");
      fs.writeFileSync(gh, "#!/bin/sh\necho 'not logged in' >&2\nexit 1\n", { mode: 0o755 });
      const refused = await runReview(h, { kind: "pr", value: "5" }, repo);
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toMatch(/not logged in/);
      expect(h.sends).toHaveLength(1);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("a cancelled tool call launches nothing", async () => {
    const h = harness();
    const repo = makeRepo();
    const controller = new AbortController();
    controller.abort();
    const review = await runReview(h, undefined, repo, controller.signal);
    expect(review.isError).toBe(true);
    expect(review.content[0]!.text).toMatch(/cancelled/);
    const ask = await runTool(h, { request: "why?" }, repo, controller.signal);
    expect(ask.isError).toBe(true);
    expect(ask.content[0]!.text).toMatch(/cancelled/);
    expect(h.sends).toHaveLength(0);
  });

  it("captures instruction text as inert data rather than executable source", async () => {
    const instructions = 'quotes " and backticks ` ${throw new Error("not code")}\nnew line';
    const h = harness({}, {
      ...DEFAULT_COUNCIL,
      instructions,
      members: [{ ...DEFAULT_COUNCIL.members[0]!, instructions }],
    });
    await runTool(h, { request: "hello" }, h.dir);
    const launchId = parseCouncilLaunchMeta(h.sends[0]!.message.details)!.launchId;
    expect(batchJson(h).context).toBe(`omp-ui council (/council). ${instructions}\nCouncil launch: ${launchId}`);
    expect(String(batchJson(h).tasks[0]!.task)).toContain(instructions);
  });

  it("reports initialization failures distinctly from empty on both surfaces", async () => {
    const cwd = tempDir("omp-ui-council-unavailable-");
    for (const stage of ["resolve", "overlay", "snapshot", "extension"] as const) {
      const h = harness({ state: { status: "unavailable", failure: { stage, message: "permission denied" } } });
      const result = await runTool(h, { request: "hello" }, cwd);
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain(stage + ": permission denied");
      expect(result.content[0]!.text).toContain("No council was launched");
      expect(result.content[0]!.text).toContain("may not fix the cause");
      expect(result.content[0]!.text).not.toContain("started without council members");
      expect(await runCommand(h, "hello", cwd)).toEqual({ text: result.content[0]!.text, level: "error" });
      expect(h.sends).toHaveLength(0);
    }
  });

  it("keeps A's exact launch set after manifest replacement and deletion while B captures B", async () => {
    const roster = (id: string): CouncilRosterResult => ({
      instructions: "shared-" + id,
      members: [{ name: "member", model: "provider/" + id, instructions: "member-" + id, enabled: true }],
      trial: { name: "trial", model: "trial/" + id, instructions: "trial-" + id, enabled: true },
      configWarnings: [],
    });
    const a = harness({}, roster("a"));
    const bSnapshot = createCouncilRosterSnapshot(roster("b"));
    writeCouncilRosterSnapshot(a.dir, bSnapshot);
    await runTool(a, { request: "first" }, a.dir);
    fs.unlinkSync(councilRosterSnapshotPath(a.dir));
    await runCommand(a, "second", a.dir);
    for (let i = 0; i < 2; i++) {
      const captured = { ...a, sends: [a.sends[i]!] };
      const blocks = batchJsons(captured);
      const launchIdA = parseCouncilLaunchMeta(a.sends[i]!.message.details)!.launchId;
      expect(blocks[0]!.context).toBe(`omp-ui council (/council). shared-a\nCouncil launch: ${launchIdA}`);
      expect(blocks[0]!.tasks[0]!.model).toBe("provider/a");
      expect(String(blocks[0]!.tasks[0]!.task)).toContain("member-a");
      expect(blocks[1]!.tasks[0]!.model).toBe("trial/a");
      expect(String(blocks[1]!.tasks[0]!.task)).toContain("trial-a");
    }
    const b = harness({ state: { status: "ready", snapshot: bSnapshot } });
    await runCommand(b, "third", b.dir);
    const launchIdB = parseCouncilLaunchMeta(b.sends[0]!.message.details)!.launchId;
    expect(batchJson(b).context).toBe(`omp-ui council (/council). shared-b\nCouncil launch: ${launchIdB}`);
    expect(batchJson(b).tasks[0]!.model).toBe("provider/b");
    expect(String(batchJson(b).tasks[0]!.task)).toContain("member-b");
    expect(batchJsons(b)[1]!.tasks[0]!.model).toBe("trial/b");
    expect(String(batchJsons(b)[1]!.tasks[0]!.task)).toContain("trial-b");
  });

  it("review refuses outside a git checkout", async () => {
    const h = harness();
    const dir = tempDir("omp-ui-council-nogit-");
    const result = await runReview(h, undefined, dir);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/git checkout/);
    expect(h.sends).toHaveLength(0);
  });

  it("a failed send surfaces as an error, never a fake launch", async () => {
    const h = harness({ sendThrows: true });
    const repo = makeRepo();
    const result = await runReview(h, undefined, repo);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/send failed/);
  });

  it("without pi.sendMessage the launch reports the incapability, never a fake launch", async () => {
    const h = harness({ withoutSend: true });
    const repo = makeRepo();
    const result = await runTool(h, { request: "hello" }, repo);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/cannot start/);
  });

  it("registers omp-ui_council with loadMode essential across ready, empty, and unavailable states", () => {
    const ready = harness();
    expect(ready.tool.name).toBe(COUNCIL_TOOL);
    expect(ready.tool.loadMode).toBe("essential");

    const empty = harness({}, { instructions: null, members: [], trial: null, configWarnings: [] });
    expect(empty.tool.name).toBe(COUNCIL_TOOL);
    expect(empty.tool.loadMode).toBe("essential");

    const unavailable = harness({
      state: { status: "unavailable", failure: { stage: "resolve", message: "permission denied" } },
    });
    expect(unavailable.tool.name).toBe(COUNCIL_TOOL);
    expect(unavailable.tool.loadMode).toBe("essential");
  });

  it("launches a 4-member snapshot in one batch with no Trial model section and advertises 1-4 member models (#1536)", async () => {
    const fourMemberCouncil: CouncilRosterResult = {
      instructions: "check carefully",
      members: [
        { name: "m1", model: "p/one", instructions: null, enabled: true },
        { name: "m2", model: "p/two", instructions: null, enabled: true },
        { name: "m3", model: "p/three", instructions: null, enabled: true },
        { name: "m4", model: "p/four", instructions: null, enabled: true },
      ],
      trial: null,
      configWarnings: [],
    };
    const h = harness({}, fourMemberCouncil);
    expect(h.tool.description).toContain("1-4 member models");
    const result = await runTool(h, { request: "compare options" }, h.dir);
    expect(result.isError).not.toBe(true);
    const blocks = batchJsons(h);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.tasks.map((t) => [t.name, t.model])).toEqual([
      ["council-m1", "p/one"],
      ["council-m2", "p/two"],
      ["council-m3", "p/three"],
      ["council-m4", "p/four"],
    ]);
    expect(launchPrompt(h)).not.toContain("Trial model");
  });

  it("attaches structured CouncilLaunchMeta details on ask, review rounds, plan mode, and trial, and rolls back review round on send failure", async () => {
    const councilWithTrial: CouncilRosterResult = {
      instructions: "check carefully",
      members: [
        { name: "opus", model: "anthropic/claude-opus-4-6", instructions: null, enabled: true },
        { name: "gpt", model: "openai/gpt-5.4:high", instructions: null, enabled: true },
      ],
      trial: { name: "qwen", model: "litellm/Qwen3", instructions: null, enabled: true },
      configWarnings: [],
    };
    const h = harness({}, councilWithTrial);
    const repo = makeRepo();

    // Ask mode: round === null, target is trimmed request excerpt
    const askRes = await runTool(h, { request: "   compare\n  caches   " }, repo);
    expect(askRes.isError).not.toBe(true);
    const askMeta = parseCouncilLaunchMeta(h.sends.at(-1)!.message.details);
    expect(askMeta).toMatchObject({
      version: COUNCIL_LAUNCH_META_VERSION,
      mode: "ask",
      target: "compare caches",
      round: null,
      members: [
        { name: "opus", model: "anthropic/claude-opus-4-6" },
        { name: "gpt", model: "openai/gpt-5.4:high" },
      ],
      trial: { name: "qwen", model: "litellm/Qwen3" },
    });

    // Review mode rounds increment per-process
    const r1 = await runReview(h, { kind: "local" }, repo);
    expect(r1.isError).not.toBe(true);
    const r1Meta = parseCouncilLaunchMeta(h.sends.at(-1)!.message.details);
    expect(r1Meta).toMatchObject({ mode: "review", target: "local changes", round: 1 });

    const r2 = await runTool(h, { review: true, request: "focus on error handling" }, repo);
    expect(r2.isError).not.toBe(true);
    const r2Meta = parseCouncilLaunchMeta(h.sends.at(-1)!.message.details);
    expect(r2Meta).toMatchObject({ mode: "review", target: "local changes", round: 2 });
    expect(r2Meta?.launchId).not.toBe(r1Meta?.launchId);

    // Plan mode: round === null, target === plan file path
    const planRes = await runTool(h, { plan: "local://feature-plan.html" }, repo);
    expect(planRes.isError).not.toBe(true);
    const planMeta = parseCouncilLaunchMeta(h.sends.at(-1)!.message.details);
    expect(planMeta).toMatchObject({
      mode: "plan",
      target: "local://feature-plan.html",
      round: null,
    });

    // Send failure rolls back reviewRound so a retry does not skip a round number
    const dir = tempDir("omp-ui-council-ext-rollback-");
    const state: CouncilBridgeState = {
      status: "ready",
      snapshot: createCouncilRosterSnapshot(DEFAULT_COUNCIL),
    };
    writeCouncilExtension(dir, state);
    const source = fs.readFileSync(councilExtensionPath(dir), "utf8");
    const outputText = transpileGeneratedExtension(source, "cjs");
    const loaded = { exports: {} as { default?: (api: unknown) => void } };
    Function("module", "exports", "require", outputText)(loaded, loaded.exports, nodeRequire);
    let shouldFail = true;
    const sends: Array<Record<string, unknown>> = [];
    let tool: ToolDefinition | null = null;
    const z: unknown = new Proxy(() => z, { get: () => z, apply: () => z });
    loaded.exports.default!({
      cwd: repo,
      supportsFinalToolCall: true,
      zod: { object: () => z, string: () => z, boolean: () => z },
      registerCommand: () => {},
      registerTool: (def: ToolDefinition) => {
        tool = def;
      },
      sendMessage: async (message: Record<string, unknown>) => {
        if (shouldFail) throw new Error("boom");
        sends.push(message);
      },
    });
    const failed = await tool!.execute("t1", { review: true, request: "first attempt" }, undefined, undefined, { cwd: repo, agent: { kind: "main" } });
    expect(failed.isError).toBe(true);
    shouldFail = false;
    const retried = await tool!.execute("t2", { review: true, request: "second attempt" }, undefined, undefined, { cwd: repo, agent: { kind: "main" } });
    expect(retried.isError).not.toBe(true);
    expect(parseCouncilLaunchMeta(sends[0]!.details)?.round).toBe(1);
  });

  describe("agent reservation guard", () => {
    const TWO_AND_TRIAL: CouncilRosterResult = {
      instructions: "find bugs",
      members: [
        { name: "alpha", model: "provider/alpha", instructions: null, enabled: true },
        { name: "beta", model: "provider/beta", instructions: null, enabled: true },
      ],
      trial: { name: "gamma", model: "provider/gamma", instructions: null, enabled: true },
      configWarnings: [],
    };

    const veto = { block: true, reason: COUNCIL_RESERVED_REASON };

    it("refuses unpinned direct calls, forged batches, flat/mixed/masked/nested calls, subagent requests, and eval/workpool spawns", async () => {
      const h = harness({}, TWO_AND_TRIAL);

      // The original two unpinned names
      expect(
        h.emitFinal({
          toolName: "task",
          toolCallId: "bad-1",
          input: {
            context: "investigate",
            tasks: [
              { name: "PresetState", agent: COUNCIL_AGENT, solutionSpace: "s", task: "t" },
              { name: "CapabilityGate", agent: COUNCIL_AGENT, solutionSpace: "s", task: "t" },
            ],
          },
        }),
      ).toEqual(veto);

      // Case-insensitive + whitespace agent detection
      expect(
        h.emitFinal({
          toolName: "task",
          toolCallId: "bad-case",
          input: {
            context: "investigate",
            tasks: [{ name: "x", agent: "  OMP-UI-COUNCIL ", model: "m", solutionSpace: "s", task: "t" }],
          },
        }),
      ).toEqual(veto);

      // Flat single-agent call and historical spawn names
      expect(h.emitFinal({ toolName: "task", toolCallId: "bad-flat", input: { agent: COUNCIL_AGENT, task: "t" } })).toEqual(veto);
      expect(h.emitFinal({ toolName: "agent", toolCallId: "bad-hist1", input: { agent: COUNCIL_AGENT, task: "t" } })).toEqual(veto);
      expect(h.emitFinal({ toolName: "agents", toolCallId: "bad-hist2", input: { agent: COUNCIL_AGENT, task: "t" } })).toEqual(veto);

      // Mixed batch (one normal, one council)
      expect(
        h.emitFinal({
          toolName: "task",
          toolCallId: "bad-mixed",
          input: {
            context: "mix",
            tasks: [
              { name: "s", agent: "scout", solutionSpace: "s", task: "t" },
              { name: "c", agent: COUNCIL_AGENT, model: "provider/alpha", solutionSpace: "s", task: "t" },
            ],
          },
        }),
      ).toEqual(veto);

      // Ordinary agents and unrelated tools pass
      expect(h.emitFinal({ toolName: "read", toolCallId: "r1", input: { path: "README.md" } })).toBeUndefined();
      expect(
        h.emitFinal({
          toolName: "task",
          toolCallId: "ok-scout",
          input: {
            context: "read about omp-ui-council",
            tasks: [
              { name: "s", agent: "scout", solutionSpace: "s", task: "check omp-ui-council" },
              { name: "r", agent: "reviewer", solutionSpace: "s", task: "review" },
              { name: "d", solutionSpace: "s", task: "implement" },
            ],
          },
        }),
      ).toBeUndefined();

      // Eval / workpool / missing ID spawns are refused
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "eval", parentToolCallId: "c1", itemIndex: 0 })).toEqual(veto);
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", itemIndex: 0 })).toEqual(veto);
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "unknown", itemIndex: 0 })).toEqual(veto);
      expect(h.emitSpawn({ agent: "scout", invocationKind: "eval", itemIndex: 0 })).toBeUndefined();

      // Subagent or missing agent.kind cannot queue a council
      for (const badCtx of [{ cwd: h.dir, agent: { kind: "sub" } }, { cwd: h.dir }]) {
        const subRes = await h.tool.execute("sub-1", { request: "help" }, undefined, undefined, badCtx);
        expect(subRes.isError).toBe(true);
        expect(subRes.content[0]!.text).toBe(COUNCIL_RESERVED_REASON);
      }
      expect(h.sends).toHaveLength(0);

      // Valid launch still works after unrelated rejections
      await runTool(h, { request: "valid question" }, h.dir);
      const [voting, trial] = batchJsons(h);

      // Masked, nested, subagent context, and malformed extras refused without spending the launch
      expect(h.emitFinal({ toolName: "task", toolCallId: "m1", masked: true, input: voting })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "m2", parentToolCallId: "p1", input: voting })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "m3", input: voting }, { agent: { kind: "sub" } })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "m4", input: { ...voting, extra: true } })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "m5", input: { ...voting, tasks: [voting.tasks[1], voting.tasks[0]] } })).toEqual(veto);
      // Premature trial refused while in voting phase
      expect(h.emitFinal({ toolName: "task", toolCallId: "premature-trial", input: trial })).toEqual(veto);

      // Exact voting batch with optional `i` and `wake` passes
      expect(h.emitFinal({ toolName: "task", toolCallId: "vote-1", input: { ...voting, i: "Running council", wake: "all" } })).toBeUndefined();
      // Replay of voting batch refused
      expect(h.emitFinal({ toolName: "task", toolCallId: "vote-2", input: voting })).toEqual(veto);
      // Out-of-order child spawns succeed once each
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "vote-1", itemIndex: 1 })).toBeUndefined();
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "vote-1", itemIndex: 1 })).toEqual(veto);
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "vote-1", itemIndex: 0 })).toBeUndefined();

      // Trial still refused until voting result arrives
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-early", input: trial })).toEqual(veto);
      h.emitResult({ toolName: "task", toolCallId: "vote-1", input: voting, isError: false });
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-1", input: { ...trial, i: "Running trial" } })).toBeUndefined();
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "trial-1", itemIndex: 0 })).toBeUndefined();
      // Replay of trial refused
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-2", input: trial })).toEqual(veto);
    });

    it("refuses launches when supportsFinalToolCall is missing while keeping child denial", async () => {
      const h = harness({ withoutFinalHook: true }, DEFAULT_COUNCIL);
      const res = await runTool(h, { request: "hi" }, h.dir);
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toContain("tool_call_final");
      expect(h.sends).toHaveLength(0);
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "any", itemIndex: 0 })).toEqual(veto);
    });

    it("revokes waiting trial on voting error and never revokes voters on trial error", async () => {
      const h = harness({}, TWO_AND_TRIAL);
      await runTool(h, { request: "first" }, h.dir);
      const [voting, trial] = batchJsons(h);
      expect(h.emitFinal({ toolName: "task", toolCallId: "v1", input: voting })).toBeUndefined();
      h.emitResult({ toolName: "task", toolCallId: "v1", input: voting, isError: true });
      // Unspent voting child revoked and trial discarded
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "v1", itemIndex: 0 })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "t1", input: trial })).toEqual(veto);
    });

    it("expires pending launches and clears auth state on session lifecycle events", async () => {
      vi.useFakeTimers();
      try {
        const h = harness({}, DEFAULT_COUNCIL);
        await runTool(h, { request: "expire me" }, h.dir);
        const batch = batchJson(h);
        vi.advanceTimersByTime(15 * 60 * 1000 + 1);
        expect(h.emitFinal({ toolName: "task", toolCallId: "late", input: batch })).toEqual(veto);

        for (const ev of ["session_switch", "session_branch", "session_tree", "session_shutdown"] as const) {
          await runTool(h, { request: `reset-${ev}` }, h.dir);
          const next = batchJsons({ ...h, sends: [h.sends.at(-1)!] })[0]!;
          h.emitLifecycle(ev);
          expect(h.emitFinal({ toolName: "task", toolCallId: `after-${ev}`, input: next })).toEqual(veto);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it("correlates approvals across reverse resolutions, denials, crossed IDs, replays, unknown IDs, and no-ID grants", async () => {
      const h = harness({}, DEFAULT_COUNCIL);
      await runTool(h, { request: "launch one" }, h.dir);
      const batch1 = batchJsons({ ...h, sends: [h.sends.at(-1)!] })[0]!;
      await runTool(h, { request: "launch two" }, h.dir);
      const batch2 = batchJsons({ ...h, sends: [h.sends.at(-1)!] })[0]!;

      // Two launches sharing one provider toolCallId, resolved in reverse order (without requiring answerable/parent)
      h.emitApprovalRequested({ approvalId: "appr-1", sessionId: "s1", toolName: "task", toolCallId: "shared-id", input: batch1 });
      h.emitApprovalRequested({ approvalId: "appr-2", sessionId: "s1", toolName: "task", toolCallId: "shared-id", input: batch2, answerable: false });
      h.emitApprovalResolved({ approvalId: "appr-2", sessionId: "s1", toolName: "task", toolCallId: "shared-id", approved: true });
      h.emitApprovalResolved({ approvalId: "appr-1", sessionId: "s1", toolName: "task", toolCallId: "shared-id", approved: true });

      // Crossed approved IDs veto without spending either launch
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "appr-1", input: batch2 })).toEqual(veto);
      // appr-1 was consumed on the crossed attempt, so replay of appr-1 also vetoes without spending batch1
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "appr-1", input: batch1 })).toEqual(veto);
      // Unknown and malformed IDs veto without spending batch1
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "unknown-id", input: batch1 })).toEqual(veto);
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "", input: batch1 })).toEqual(veto);

      // Re-requesting and denying batch1 removes the record and vetoes without spending batch1
      h.emitApprovalRequested({ approvalId: "appr-1-deny", sessionId: "s1", toolName: "task", toolCallId: "shared-id", input: batch1 });
      h.emitApprovalResolved({ approvalId: "appr-1-deny", sessionId: "s1", toolName: "task", toolCallId: "shared-id", approved: false });
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "appr-1-deny", input: batch1 })).toEqual(veto);

      // batch2 still succeeds with its matching approved ID
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "appr-2", input: batch2 })).toBeUndefined();
      // Active collision: while batch2 is active on shared-id, batch1 cannot also admit on shared-id
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", input: batch1 })).toEqual(veto);
      // Complete batch2 (spawn + matching result) to clear shared-id
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "shared-id", itemIndex: 0 })).toBeUndefined();
      h.emitResult({ toolName: "task", toolCallId: "shared-id", input: batch2, isError: false });

      // No-ID grant (prior grant / older OMP) still admits batch1
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", input: batch1 })).toBeUndefined();
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "shared-id", itemIndex: 0 })).toBeUndefined();
      // Replay of appr-2 after admission is refused
      expect(h.emitFinal({ toolName: "task", toolCallId: "shared-id", approvalId: "appr-2", input: batch2 })).toEqual(veto);
    });

    it("gates tool_result on main/root and matching input, supporting result before or after spawn and trial gating", async () => {
      const h = harness({}, TWO_AND_TRIAL);
      await runTool(h, { request: "result-before-spawn" }, h.dir);
      const [voting1, trial1] = batchJsons({ ...h, sends: [h.sends.at(-1)!] });

      expect(h.emitFinal({ toolName: "task", toolCallId: "call-1", input: voting1 })).toBeUndefined();

      // Unrelated results (subagent, nested parentToolCallId, missing or mismatched input) are ignored
      h.emitResult({ toolName: "task", toolCallId: "call-1", input: voting1, isError: false }, { agent: { kind: "sub" } });
      h.emitResult({ toolName: "task", toolCallId: "call-1", parentToolCallId: "p1", input: voting1, isError: false });
      h.emitResult({ toolName: "task", toolCallId: "call-1", isError: false });
      h.emitResult({ toolName: "task", toolCallId: "call-1", input: trial1, isError: false });
      // Trial is still gated
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-1", input: trial1 })).toEqual(veto);

      // Legitimate result BEFORE spawn enables trial while keeping child slots open until spawned
      h.emitResult({ toolName: "task", toolCallId: "call-1", input: voting1, isError: false });
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "call-1", itemIndex: 0 })).toBeUndefined();
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "call-1", itemIndex: 1 })).toBeUndefined();
      // Trial now requires its own matching approval when approvalId is supplied
      h.emitApprovalRequested({ approvalId: "trial-appr", sessionId: "s1", toolName: "task", toolCallId: "trial-1", input: trial1 });
      // Unapproved trial approval vetoes without spending trial
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-1", approvalId: "trial-appr", input: trial1 })).toEqual(veto);
      h.emitApprovalRequested({ approvalId: "trial-appr-2", sessionId: "s1", toolName: "task", toolCallId: "trial-1", input: trial1 });
      h.emitApprovalResolved({ approvalId: "trial-appr-2", sessionId: "s1", toolName: "task", toolCallId: "trial-1", approved: true });
      expect(h.emitFinal({ toolName: "task", toolCallId: "trial-1", approvalId: "trial-appr-2", input: trial1 })).toBeUndefined();
      // Legitimate result AFTER spawn clears dispatch
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "trial-1", itemIndex: 0 })).toBeUndefined();
      h.emitResult({ toolName: "task", toolCallId: "trial-1", input: trial1, isError: false });
      expect(h.emitSpawn({ agent: COUNCIL_AGENT, invocationKind: "task", parentToolCallId: "trial-1", itemIndex: 0 })).toEqual(veto);
    });

    it("expires abandoned approvals and ignores late resolutions after session reset", async () => {
      vi.useFakeTimers();
      try {
        const h = harness({}, DEFAULT_COUNCIL);
        await runTool(h, { request: "expire-approval" }, h.dir);
        const batch1 = batchJsons({ ...h, sends: [h.sends.at(-1)!] })[0]!;
        h.emitApprovalRequested({ approvalId: "exp-1", sessionId: "s1", toolName: "task", toolCallId: "c1", input: batch1 });
        h.emitApprovalResolved({ approvalId: "exp-1", sessionId: "s1", toolName: "task", toolCallId: "c1", approved: true });
        vi.advanceTimersByTime(15 * 60 * 1000 + 1);
        expect(h.emitFinal({ toolName: "task", toolCallId: "c1", approvalId: "exp-1", input: batch1 })).toEqual(veto);

        // Late resolution after reset cannot create a record
        await runTool(h, { request: "reset-approval" }, h.dir);
        const batch2 = batchJsons({ ...h, sends: [h.sends.at(-1)!] })[0]!;
        h.emitApprovalRequested({ approvalId: "rst-1", sessionId: "s1", toolName: "task", toolCallId: "c2", input: batch2 });
        h.emitLifecycle("session_switch");
        h.emitApprovalResolved({ approvalId: "rst-1", sessionId: "s1", toolName: "task", toolCallId: "c2", approved: true });
        expect(h.emitFinal({ toolName: "task", toolCallId: "c2", approvalId: "rst-1", input: batch2 })).toEqual(veto);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  STEP_SUMMARIES_COMMAND,
  STEP_SUMMARIES_STATUS_KEY,
  parseStepSummariesSnapshot,
} from "./step-summaries";
import { writeStepSummariesExtension } from "./step-summaries-extension";

const tmpDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-step-summaries-ext-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("step-summaries-extension", () => {
  it("loads in-process, replays saved model_usage captions on arm, and ignores error/aborted/off-branch entries", async () => {
    const dir = mkTmp();
    const extPath = writeStepSummariesExtension(dir);
    expect(fs.existsSync(extPath)).toBe(true);

    const mod = await import(`${extPath}?t=${Date.now()}`);
    const register = mod.default as (pi: unknown) => void;

    const commands = new Map<string, (args: string, ctx: unknown) => Promise<void> | void>();
    const events = new Map<string, (event: unknown, ctx: unknown) => void>();
    const statuses: Array<{ key: string; text: string | undefined }> = [];

    class FakeAgentSession {
      settings = {};
      sessionId = "sess-1";
      sessionManager: unknown;
      isAborting = false;
      prompt() {
        return Promise.resolve();
      }
    }

    register({
      pi: { AgentSession: FakeAgentSession },
      registerCommand: (name: string, opts: { handler: (args: string, ctx: unknown) => Promise<void> | void }) => {
        commands.set(name, opts.handler);
      },
      on: (event: string, handler: (event: unknown, ctx: unknown) => void) => {
        events.set(event, handler);
      },
    });

    expect(commands.has(STEP_SUMMARIES_COMMAND)).toBe(true);
    expect(events.has("turn_end")).toBe(true);
    expect(events.has("session_switch")).toBe(true);
    expect(events.has("session_branch")).toBe(true);
    expect(events.has("session_tree")).toBe(true);

    const branch = [
      { id: "e1", type: "message", message: { role: "assistant", timestamp: 1700000001000 } },
      { id: "e2", type: "message", message: { role: "toolResult", timestamp: 1700000001500 } },
      { id: "e3", type: "message", message: { role: "assistant", timestamp: 1700000002000 } },
    ];
    const entries = [
      ...branch,
      {
        id: "u1",
        parentId: "e2",
        type: "model_usage",
        purpose: "step-summary",
        stopReason: "stop",
        completion: { reply: "Read `config.ts` and **verified** schema" },
      },
      {
        id: "u2",
        parentId: "e3",
        type: "model_usage",
        purpose: "step-summary",
        stopReason: "error",
        completion: { reply: "Should be ignored on error" },
      },
      {
        id: "u3",
        parentId: "e3",
        type: "model_usage",
        purpose: "step-summary",
        stopReason: "aborted",
        completion: { reply: "Should be ignored on abort" },
      },
      {
        id: "u4",
        parentId: "off-branch-id",
        type: "model_usage",
        purpose: "step-summary",
        stopReason: "stop",
        completion: { reply: "Off-branch caption" },
      },
    ];

    const sessionManager = {
      getSessionId: () => "sess-1",
      getBranch: () => branch,
      getEntries: () => entries,
    };
    const ui = {
      setStatus: (key: string, text: string | undefined) => {
        statuses.push({ key, text });
      },
    };

    const session = new FakeAgentSession();
    session.sessionManager = sessionManager;
    await session.prompt();

    // Arm command
    await commands.get(STEP_SUMMARIES_COMMAND)!("", { ui, sessionManager });
    expect(statuses.length).toBeGreaterThanOrEqual(1);
    const last = statuses.at(-1)!;
    expect(last.key).toBe(STEP_SUMMARIES_STATUS_KEY);

    const snap = parseStepSummariesSnapshot(last.text);
    expect(snap).not.toBeNull();
    // Outside omp's bunfs shim, side-request helpers are absent -> available: false
    expect(snap!.available).toBe(false);
    expect(snap!.unavailable).toBe("missing-api");
    expect(snap!.sessionId).toBe("sess-1");
    // Saved caption from branch still replays cleanly with markdown stripped
    expect(snap!.captions).toEqual({
      "1700000001000": "Read config.ts and verified schema",
    });

    // Branch switch rebuilds captions for the new branch
    const emptyManager = {
      getSessionId: () => "sess-2",
      getBranch: () => [],
      getEntries: () => [],
    };
    session.sessionManager = emptyManager;
    events.get("session_switch")!({}, { ui, sessionManager: emptyManager });
    const switched = parseStepSummariesSnapshot(statuses.at(-1)!.text);
    expect(switched).not.toBeNull();
    expect(switched!.sessionId).toBe("sess-2");
    expect(switched!.captions).toEqual({});
    expect(switched!.revision).toBeGreaterThan(snap!.revision);
  });
});

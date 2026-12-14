import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PRECISE_COMMAND,
  PRECISE_STATUS_KEY,
  parsePreciseSnapshot,
  type PreciseSnapshot,
} from "./precise";
import { preciseExtensionPath, writePreciseExtension } from "./precise-extension";
import {
  transpileGeneratedExtension,
  typecheckGeneratedExtension,
} from "./generated-extension-test-utils";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-precise-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface SessionOptions {
  planMode?: boolean;
  vibeMode?: boolean;
  goalStatus?: string | null;
  contextMode?: string | null;
  withoutPreciseApi?: boolean;
}

interface Harness {
  AgentSession: new (id: string, opts?: SessionOptions) => FakeSession;
  arm: () => Promise<void>;
  command: (cmd: "toggle" | "on" | "off", requestId?: string, sessionId?: string) => Promise<void>;
  fireEvent: (event: string) => void;
  snapshot: () => PreciseSnapshot;
  statuses: PreciseSnapshot[];
  notices: string[];
}

interface FakeSession {
  id: string;
  preciseState: { enabled: boolean } | undefined;
  planMode: boolean;
  vibeMode: boolean;
  goalStatus: string | null;
  contextMode: string | null;
  modeChanges: string[];
  prompt(text: string): Promise<void>;
}

function buildHarness(): Harness {
  const file = writePreciseExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  const outputText = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", outputText)(loaded, loaded.exports);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated precise extension has no default factory");

  const statuses: PreciseSnapshot[] = [];
  const notices: string[] = [];
  const listeners = new Map<string, Array<() => void>>();
  let handler: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;

  class FakeAgentSession implements FakeSession {
    id: string;
    preciseState: { enabled: boolean } | undefined;
    planMode: boolean;
    vibeMode: boolean;
    goalStatus: string | null;
    contextMode: string | null;
    modeChanges: string[] = [];
    sessionManager: {
      getSessionId: () => string;
      appendModeChange: (mode: string) => void;
      buildSessionContext: () => { mode?: string };
    };
    getPreciseModeState?: () => { enabled: boolean } | undefined;
    setPreciseModeState?: (state: { enabled: boolean } | undefined) => void;

    constructor(id: string, opts: SessionOptions = {}) {
      this.id = id;
      this.planMode = opts.planMode === true;
      this.vibeMode = opts.vibeMode === true;
      this.goalStatus = opts.goalStatus ?? null;
      this.contextMode = opts.contextMode ?? null;
      this.sessionManager = {
        getSessionId: () => this.id,
        appendModeChange: (mode: string) => {
          this.modeChanges.push(mode);
        },
        buildSessionContext: () =>
          this.contextMode === null ? {} : { mode: this.contextMode },
      };
      if (opts.withoutPreciseApi !== true) {
        this.getPreciseModeState = () => this.preciseState;
        this.setPreciseModeState = (next) => {
          this.preciseState = next;
        };
      }
    }

    async prompt(): Promise<void> {}
    getPlanModeState() {
      return this.planMode ? { enabled: true } : undefined;
    }
    getVibeModeState() {
      return this.vibeMode ? { enabled: true } : undefined;
    }
    getGoalModeState() {
      return this.goalStatus !== null ? { goal: { status: this.goalStatus } } : undefined;
    }
  }

  factory({
    pi: { AgentSession: FakeAgentSession },
    registerCommand(name: string, opts: { handler: typeof handler }) {
      if (name === PRECISE_COMMAND) handler = opts.handler;
    },
    on(event: string, fn: () => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
  });

  const ui = {
    setStatus(key: string, text: string | undefined) {
      if (key !== PRECISE_STATUS_KEY || text === undefined) return;
      const parsed = parsePreciseSnapshot(text);
      if (parsed !== null) statuses.push(parsed);
    },
    notify(msg: string) {
      notices.push(msg);
    },
  };

  return {
    AgentSession: FakeAgentSession,
    async arm() {
      await handler!("", { ui });
    },
    async command(cmd, requestId = "req-1", sessionId) {
      const latest = statuses.at(-1);
      if (!latest) throw new Error("not armed");
      const req = {
        requestId,
        sessionId: sessionId ?? latest.sessionId,
        processKey: latest.processKey,
        command: cmd,
      };
      await handler!(`command ${JSON.stringify(req)}`, { ui });
    },
    fireEvent(event) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
    snapshot() {
      const s = statuses.at(-1);
      if (!s) throw new Error("no snapshot published");
      return s;
    },
    statuses,
    notices,
  };
}

describe("generated precise extension (#1747)", () => {
  it("writes a valid TypeScript extension to the lineage dir", () => {
    const dir = tempLineage();
    const file = writePreciseExtension(dir);
    expect(file).toBe(preciseExtensionPath(dir));
    expect(() => typecheckGeneratedExtension(file)).not.toThrow();
  });

  it("reports available: false cleanly on pre-19.6.0 binaries without getPreciseModeState", async () => {
    const h = buildHarness();
    const session = new h.AgentSession("s-old", { withoutPreciseApi: true });
    await session.prompt("/omp-ui-precise");
    await h.arm();
    expect(h.snapshot()).toMatchObject({
      available: false,
      enabled: false,
    });
    expect(h.snapshot().unavailable).toContain("19.6.0");
  });

  it("toggles precise mode on and off and persists via appendModeChange", async () => {
    const h = buildHarness();
    const session = new h.AgentSession("s-1");
    await session.prompt("/omp-ui-precise");
    await h.arm();
    expect(h.snapshot()).toMatchObject({ available: true, enabled: false });

    await h.command("on", "r1");
    expect(session.preciseState).toEqual({ enabled: true });
    expect(session.modeChanges).toEqual(["precise"]);
    expect(h.snapshot()).toMatchObject({
      enabled: true,
      result: { requestId: "r1", ok: true },
    });

    await h.command("off", "r2");
    expect(session.preciseState).toBeUndefined();
    expect(session.modeChanges).toEqual(["precise", "none"]);
    expect(h.snapshot()).toMatchObject({
      enabled: false,
      result: { requestId: "r2", ok: true },
    });
  });

  it("restores precise mode from session context on arm without duplicating appendModeChange", async () => {
    const h = buildHarness();
    const session = new h.AgentSession("s-resume", { contextMode: "precise" });
    await session.prompt("/omp-ui-precise");
    await h.arm();
    expect(session.preciseState).toEqual({ enabled: true });
    expect(session.modeChanges).toEqual([]);
    expect(h.snapshot().enabled).toBe(true);
  });

  it("refuses entry while plan, vibe, or an unfinished goal owns the mode slot", async () => {
    for (const [label, opts, expected] of [
      ["plan", { planMode: true }, "Exit plan mode"],
      ["vibe", { vibeMode: true }, "Exit vibe mode"],
      ["goal", { goalStatus: "active" }, "Exit or drop the current goal"],
    ] as const) {
      const h = buildHarness();
      const session = new h.AgentSession(`s-${label}`, opts);
      await session.prompt("/omp-ui-precise");
      await h.arm();
      await h.command("on", `r-${label}`);
      expect(h.snapshot().enabled).toBe(false);
      expect(h.snapshot().result).toMatchObject({
        requestId: `r-${label}`,
        ok: false,
        text: expect.stringContaining(expected),
      });
    }
  });
});

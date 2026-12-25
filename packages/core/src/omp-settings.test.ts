import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveOmpBinary } from "./paths";
import { readInstalledOmpVersion } from "./omp-update";
import { compareVersions } from "./semver";
import {
  AUTH_ENCRYPT_KEY,
  BASH_GIT_GUARD_KEY,
  execOmpConfigRunner,
  parseEnumOptions,
  readOmpCompactionMethods,
  readOmpGoalContinuationModes,
  readOmpSettings,
  readWebSearchProviders,
  resetOmpSetting,
  SPEECH_CLOUD_SETTING_KEY,
  TOOL_INTERCEPTOR_ENABLED_KEY,
  TOOL_INTERCEPTOR_RULES_KEY,
  writeOmpSetting,
  OMP_MAX_CONCURRENCY_KEY,
  OMP_MODEL_ROLES_KEY,
  OMP_TELEMETRY_EXPORT_KEY,
  SHARE_SETTING_GROUP,
  PYTHON_INTERPRETER_KEY,
  pristineEnvironment,
  type OmpConfigRunner,
} from "./omp-settings";
import type { OmpSettingValue } from "./types";
import {
  AGENT_PREWALK_AUTO_KEY,
  COMPACTION_MODEL_THRESHOLD_SETTING_GROUP,
  COMPOSER_PREDICTIONS_KEY,
  COMPOSER_PREDICTION_ALTERNATIVES_KEY,
  CONTEXT_FILES_EXTRA_KEY,
  EVAL_ENV_PASSTHROUGH_NAMES_KEY,
  EVAL_ENV_PASSTHROUGH_PREFIXES_KEY,
  INPUT_CONTINUE_SHORTCUTS_KEY,
  LIVE_AUTO_GAIN_KEY,
  LIVE_ECHO_CANCELLATION_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_NOISE_SUPPRESSION_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  MCP_ACP_SERVERS_KEY,
  MCP_ALLOWED_SERVERS_KEY,
  SESSION_MAX_COST_KEY,
  SESSION_WARN_COST_KEY,
  RESTRICTED_FOLDERS_KEY,
  COMPOSER_PREDICTION_TIMEOUT_MS_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
  HINDSIGHT_CONVERSATION_TAGS_KEY,
  TASK_AGENT_CACHE_RETENTION_KEY,
  TASK_AGENT_MCP_KEY,
  TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
  TASK_MAX_EFFORT_BY_MODEL_KEY,
  UNPAUSED_PROVIDERS_KEY,
} from "./omp-settings-keys";

const OMP = "/x/omp";

/** A `config list --json` entry, with omp's own field names. */
function entry(
  value: unknown,
  type = "boolean",
  description = "Advisor on",
): unknown {
  return { value, type, description };
}

interface Reads {
  /** Values in the project cwd — the effective read. Omit for "same as global". */
  effective?: Record<string, unknown>;
  global: Record<string, unknown>;
  pristine: Record<string, unknown>;
  /** Human `config list` text supplying enum members. */
  human?: string;
  /** Keys naming a read that must reject instead of resolving. */
  reject?: Partial<
    Record<"effective" | "global" | "pristine" | "human", string>
  >;
}

/**
 * A runner that never spawns. The two `--json` reads carrying process.env
 * differ only by cwd, so the effective read is identified by its cwd; the
 * pristine read is the one whose HOME was replaced.
 */
function fakeRunner(
  reads: Reads,
  projectCwd: string | null,
): OmpConfigRunner & { calls: number } {
  const run = async (
    args: readonly string[],
    opts: { cwd: string; env: NodeJS.ProcessEnv },
  ) => {
    run.calls += 1;
    const which =
      args.includes("--json") === false
        ? "human"
        : opts.env.HOME !== process.env.HOME
          ? "pristine"
          : projectCwd !== null && opts.cwd === projectCwd
            ? "effective"
            : "global";
    const failure = reads.reject?.[which];
    if (failure !== undefined) throw new Error(failure);
    if (which === "human") return reads.human ?? "";
    if (which === "pristine") return JSON.stringify(reads.pristine);
    if (which === "effective")
      return JSON.stringify(reads.effective ?? reads.global);
    return JSON.stringify(reads.global);
  };
  run.calls = 0;
  return run;
}

describe("readOmpCompactionMethods", () => {
  it("uses pristine capability and preserves the effective configured subset", async () => {
    const methods = await readOmpCompactionMethods(
      { ompPath: OMP, projectCwd: "/repo" },
      fakeRunner(
        {
          effective: {
            "compaction.methodOrder": entry(["soft", "remote", "soft", "removed"]),
          },
          global: {},
          pristine: {
            "compaction.methodOrder": entry(["remote", "snapcompact", "soft"]),
          },
        },
        "/repo",
      ),
    );
    expect(methods).toEqual({
      supported: ["remote", "snapcompact", "soft"],
      configuredOrder: ["soft", "remote"],
    });
  });

  it("rejects malformed or missing method arrays", async () => {
    await expect(
      readOmpCompactionMethods(
        { ompPath: OMP, projectCwd: null },
        fakeRunner({ global: {}, pristine: {} }, null),
      ),
    ).rejects.toThrow("compaction.methodOrder");
  });
});

describe("readOmpGoalContinuationModes", () => {
  it("reads the effective project value through and rejects a malformed one", async () => {
    const read = (value: unknown) =>
      readOmpGoalContinuationModes(
        { ompPath: OMP, projectCwd: "/repo" },
        fakeRunner(
          { effective: { "goal.continuationModes": entry(value, "array") }, global: {}, pristine: {} },
          "/repo",
        ),
      );
    await expect(read(["interactive"])).resolves.toEqual(["interactive"]);
    await expect(read([])).resolves.toEqual([]);
    await expect(read("interactive")).rejects.toThrow("goal.continuationModes");
  });
});

describe("readOmpSettings", () => {

  it("runs catalog probes with explicit provider access but no agent owner env", async () => {
    const env = { ...process.env, OPENAI_API_KEY: "ordinary", OMP_UI_AGENT_KEY_TEST: "private", OMP_UI_AGENT_SOURCES: "private" };
    const stdout = await execOmpConfigRunner(process.execPath)([
      "-e",
      `process.stdout.write(JSON.stringify([process.env.OPENAI_API_KEY === "ordinary",
        Object.keys(process.env).some(key => /^OMP_UI_AGENT_/i.test(key))]))`,
    ], { cwd: os.tmpdir(), env });
    expect(JSON.parse(stdout)).toEqual([true, false]);
    expect(env.OMP_UI_AGENT_KEY_TEST).toBe("private");
  });

  it("forces plain output on every spawn (issue #812)", async () => {
    // The real execFile runner, with node standing in for omp: the child
    // prints what the environment it received carries. An inherited
    // FORCE_COLOR=1 in the caller's env must not survive into the spawn.
    const stdout = await execOmpConfigRunner(process.execPath)(
      [
        "-e",
        "process.stdout.write(JSON.stringify([process.env.NO_COLOR, process.env.FORCE_COLOR]))",
      ],
      { cwd: os.tmpdir(), env: { ...process.env, FORCE_COLOR: "1" } },
    );
    expect(JSON.parse(stdout)).toEqual(["1", "0"]);
  });
  it("marks a value the project layer overrides as project", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: "/repo" },
      fakeRunner(
        {
          effective: { "advisor.enabled": entry(false) },
          global: { "advisor.enabled": entry(true) },
          pristine: { "advisor.enabled": entry(true) },
        },
        "/repo",
      ),
    );
    expect(snapshot.error).toBeNull();
    const found = snapshot.entries.find((e) => e.key === "advisor.enabled");
    expect(found).toMatchObject({
      value: false,
      layer: "project",
      type: "boolean",
    });
  });

  it("marks a value only the global config changes as global", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: "/repo" },
      fakeRunner(
        {
          effective: { "advisor.enabled": entry(false) },
          global: { "advisor.enabled": entry(false) },
          pristine: { "advisor.enabled": entry(true) },
        },
        "/repo",
      ),
    );
    expect(
      snapshot.entries.find((e) => e.key === "advisor.enabled"),
    ).toMatchObject({
      value: false,
      layer: "global",
    });
  });

  it("marks a value no layer touches as default", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "advisor.enabled": entry(true) },
          pristine: { "advisor.enabled": entry(true) },
        },
        null,
      ),
    );
    expect(
      snapshot.entries.find((e) => e.key === "advisor.enabled"),
    ).toMatchObject({
      value: true,
      layer: "default",
    });
  });

  it("resolves with omp's message and no entries when a value read fails", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "advisor.enabled": entry(true) },
          pristine: { "advisor.enabled": entry(true) },
          reject: { global: "omp: config unreadable" },
        },
        null,
      ),
    );
    expect(snapshot.entries).toEqual([]);
    expect(snapshot.error).toBe("omp: config unreadable");
  });

  it("keeps every option null but stays non-fatal when the enum read fails", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "advisor.syncBacklog": entry("off", "enum", "Backlog sync"),
          },
          pristine: {
            "advisor.syncBacklog": entry("off", "enum", "Backlog sync"),
          },
          reject: { human: "boom" },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.length).toBeGreaterThan(0);
    expect(snapshot.entries.every((e) => e.options === null)).toBe(true);
  });

  it("reports a missing binary as a snapshot rather than throwing", async () => {
    const snapshot = await readOmpSettings({ ompPath: null, projectCwd: null });
    expect(snapshot).toEqual({
      entries: [],
      agentDir: null,
      projectConfigPath: null,
      error: "omp binary not found",
    });
  });

  it("skips keys omp does not publish and credentials it redacts", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "advisor.enabled": entry(true),
            autoResume: {
              value: "x",
              type: "string",
              description: "",
              redacted: true,
            },
          },
          pristine: { "advisor.enabled": entry(true) },
        },
        null,
      ),
    );
    expect(snapshot.entries.map((e) => e.key)).toEqual(["advisor.enabled"]);
  });

  it("emits the allowlisted task.maxConcurrency with omp's number schema", async () => {
    const schema = entry(32, "number", "Maximum number of subagents running concurrently");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: "/repo" },
      fakeRunner(
        {
          effective: { [OMP_MAX_CONCURRENCY_KEY]: entry(8, "number", "Maximum number of subagents running concurrently") },
          global: { [OMP_MAX_CONCURRENCY_KEY]: schema },
          pristine: { [OMP_MAX_CONCURRENCY_KEY]: schema },
        },
        "/repo",
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === OMP_MAX_CONCURRENCY_KEY)).toMatchObject({
      type: "number",
      description: "Maximum number of subagents running concurrently",
      value: 8,
      globalValue: 32,
      layer: "project",
    });
  });

  it("emits nothing for task.maxConcurrency on an omp that predates the key", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(snapshot.entries.some((e) => e.key === OMP_MAX_CONCURRENCY_KEY)).toBe(false);
  });

  it("emits both spend caps as unset numbers when omp publishes them without a value (#952)", async () => {
    // omp 18.13 lists both keys as {type:"number", description:""} when unset.
    const unset = { type: "number", description: "" };
    const keys = { [SESSION_WARN_COST_KEY]: unset, [SESSION_MAX_COST_KEY]: unset };
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: keys, pristine: keys }, null),
    );
    expect(snapshot.error).toBeNull();
    for (const key of [SESSION_WARN_COST_KEY, SESSION_MAX_COST_KEY]) {
      const found = snapshot.entries.find((e) => e.key === key);
      expect(found).toMatchObject({ type: "number" });
      expect(found?.value).toBeUndefined();
    }
  });

  it("emits the allowlisted speech speed keys with omp's number schema (#836)", async () => {
    const schema = entry(1, "number", "Speaking rate");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "speech.speed": schema, "tts.localSpeed": schema },
          pristine: { "speech.speed": schema, "tts.localSpeed": schema },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    for (const key of ["speech.speed", "tts.localSpeed"]) {
      expect(snapshot.entries.find((e) => e.key === key)).toMatchObject({
        type: "number",
        options: null,
        value: 1,
      });
    }
  });

  it("emits the allowlisted telemetry.otlpExportEnabled boolean", async () => {
    const schema = entry(true, "boolean", "Allow OMP to export traces, logs, and metrics using OTEL_* endpoints.");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { [OMP_TELEMETRY_EXPORT_KEY]: schema },
          pristine: { [OMP_TELEMETRY_EXPORT_KEY]: schema },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(
      snapshot.entries.find((e) => e.key === OMP_TELEMETRY_EXPORT_KEY),
    ).toMatchObject({
      type: "boolean",
      value: true,
      layer: "default",
    });
  });

  it("emits the allowlisted hindsight.globalScope boolean (#1033)", async () => {
    const schema = entry(true, "boolean", "Allow hindsight retain/learn to write global-scope memories");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "hindsight.globalScope": schema },
          pristine: { "hindsight.globalScope": schema },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(
      snapshot.entries.find((e) => e.key === "hindsight.globalScope"),
    ).toMatchObject({
      type: "boolean",
      value: true,
      layer: "default",
    });
  });

  it("emits nothing for hindsight.globalScope on an omp that predates the key (#1033)", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(
      snapshot.entries.some((e) => e.key === "hindsight.globalScope"),
    ).toBe(false);
  });

  it("emits the allowlisted share keys for the first-share dialog", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "share.store": entry("blob", "enum", "Where /share uploads the encrypted session blob"),
            "share.serverUrl": entry("https://my.omp.sh/s", "string", "Share viewer/upload base"),
            "share.redactSecrets": entry(true, "boolean", "Run the secret obfuscator over /share snapshots"),
          },
          pristine: {},
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.map((e) => e.key)).toEqual(SHARE_SETTING_GROUP.keys);
    expect(snapshot.entries.find((e) => e.key === "share.store")).toMatchObject({
      type: "enum",
      value: "blob",
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "share.redactSecrets")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
  });

  it("emits the python keys with omp's schema and scraped enum members", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [PYTHON_INTERPRETER_KEY]: entry(
              "",
              "string",
              "Optional path to an exact Python executable. When set, automatic Python runtime discovery is skipped.",
            ),
            "python.kernelMode": entry(
              "session",
              "enum",
              "Keep the IPython kernel alive across eval calls or start fresh each time",
            ),
          },
          pristine: {
            [PYTHON_INTERPRETER_KEY]: entry("", "string", ""),
            "python.kernelMode": entry("session", "enum", ""),
          },
          human: "python.kernelMode = session (session|per-call)",
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    const python = snapshot.entries.filter((e) => e.key.startsWith("python."));
    expect(python.map((e) => e.key)).toEqual([PYTHON_INTERPRETER_KEY, "python.kernelMode"]);
    expect(python[0]).toMatchObject({
      type: "string",
      value: "",
      options: null,
      layer: "default",
    });
    expect(python[1]).toMatchObject({
      type: "enum",
      value: "session",
      options: ["session", "per-call"],
      layer: "default",
    });
  });

  it("emits the git guard key when the binary publishes it (#832)", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [BASH_GIT_GUARD_KEY]: entry(
              false,
              "boolean",
              "Refuse git commands that discard or move shared work in the bash tool",
            ),
          },
          pristine: { [BASH_GIT_GUARD_KEY]: entry(false, "boolean", "") },
          human: "",
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === BASH_GIT_GUARD_KEY)).toMatchObject({
      type: "boolean",
      value: false,
      layer: "default",
    });
  });

  it("emits sharpshooter.minPromptLength and statusLine.segmentOptions when published (#887)", async () => {
    const prompt = entry(16, "number", "Minimum prompt length for extraction");
    const segments = entry({}, "record", "Status line segment options");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "sharpshooter.minPromptLength": prompt,
            "statusLine.segmentOptions": segments,
          },
          pristine: {
            "sharpshooter.minPromptLength": prompt,
            "statusLine.segmentOptions": segments,
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(
      snapshot.entries.find((e) => e.key === "sharpshooter.minPromptLength"),
    ).toMatchObject({ type: "number", value: 16, options: null });
    expect(
      snapshot.entries.find((e) => e.key === "statusLine.segmentOptions"),
    ).toMatchObject({ type: "record", value: {}, options: null });
  });

  it("emits nothing for the #887 keys on an omp that predates them", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(
      snapshot.entries.some((e) => e.key === "sharpshooter.minPromptLength"),
    ).toBe(false);
    expect(
      snapshot.entries.some((e) => e.key === "statusLine.segmentOptions"),
    ).toBe(false);
  });

  it("emits both composer prediction keys when the binary publishes them (#1030)", async () => {
    const master = entry(true, "boolean", "Composer Predictions");
    const alternatives = entry(false, "boolean", "Prediction Alternatives");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [COMPOSER_PREDICTIONS_KEY]: master,
            [COMPOSER_PREDICTION_ALTERNATIVES_KEY]: alternatives,
          },
          pristine: {
            [COMPOSER_PREDICTIONS_KEY]: master,
            [COMPOSER_PREDICTION_ALTERNATIVES_KEY]: alternatives,
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(
      snapshot.entries.find((e) => e.key === COMPOSER_PREDICTIONS_KEY),
    ).toMatchObject({ type: "boolean", value: true, options: null });
    expect(
      snapshot.entries.find(
        (e) => e.key === COMPOSER_PREDICTION_ALTERNATIVES_KEY,
      ),
    ).toMatchObject({ type: "boolean", value: false, options: null });
  });

  it("emits nothing for the composer prediction keys on an omp that predates them (#1030)", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(
      snapshot.entries.some((e) => e.key === COMPOSER_PREDICTIONS_KEY),
    ).toBe(false);
    expect(
      snapshot.entries.some(
        (e) => e.key === COMPOSER_PREDICTION_ALTERNATIVES_KEY,
      ),
    ).toBe(false);
  });

  it("emits the #1206 keys with omp's own schema when the binary publishes them", async () => {
    const nudges = entry("capped", "enum", "Mid-Run Todo Nudges");
    const array = entry(["google-antigravity"], "array", "Unpaused Providers");
    const record = entry({ scout: "on" }, "record", "per-agent prewalk");
    const map = {
      "todo.midRunNudges": nudges,
      "grep.contextBefore": entry(0, "number", "Grep Context Before"),
      "grep.contextAfter": entry(0, "number", "Grep Context After"),
      "commit.enabled": entry(true, "boolean", "Selective commit"),
      "mnemopi.recallRelevance": entry("off", "enum", "Recall Relevance"),
      "mnemopi.embeddingQueryPrefix": entry(undefined, "string", "Query Prefix"),
      "mnemopi.embeddingInputType": entry(false, "boolean", "Input Type"),
      "mnemopi.denseMinCosine": entry(0.5, "number", "Dense Min Cosine"),
      "task.autoParallel": entry("off", "enum", "Auto Parallel"),
      "find.verifyModel": entry(undefined, "string", "Verify Model"),
      "find.hitThreshold": entry(undefined, "number", "Hit Threshold"),
      "disassembler.backend": entry("auto", "enum", "Disassembler"),
      [UNPAUSED_PROVIDERS_KEY]: array,
      [AGENT_PREWALK_AUTO_KEY]: record,
    };
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: map, pristine: map }, null),
    );
    expect(snapshot.error).toBeNull();
    // One entry per allowlisted key — the page hides keys omp does not publish,
    // so an omitted key here would silently drop a shipped row.
    const keys = snapshot.entries.map((e) => e.key);
    for (const key of Object.keys(map)) expect(keys).toContain(key);
    expect(snapshot.entries.find((e) => e.key === UNPAUSED_PROVIDERS_KEY)).toMatchObject({
      type: "array",
      value: ["google-antigravity"],
    });
    expect(snapshot.entries.find((e) => e.key === AGENT_PREWALK_AUTO_KEY)).toMatchObject({
      type: "record",
      value: { scout: "on" },
    });
  });

  it("emits nothing for the #1206 keys on an omp that predates them", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "todo.midRunNudges",
      "grep.contextBefore",
      "grep.contextAfter",
      "commit.enabled",
      "mnemopi.recallRelevance",
      "mnemopi.embeddingQueryPrefix",
      "mnemopi.embeddingInputType",
      "mnemopi.denseMinCosine",
      "task.autoParallel",
      "find.verifyModel",
      "find.hitThreshold",
      "disassembler.backend",
      UNPAUSED_PROVIDERS_KEY,
      AGENT_PREWALK_AUTO_KEY,
    ]) {
      expect(snapshot.entries.some((e) => e.key === key)).toBe(false);
    }
  });
});

describe("OpenRouter variant", () => {
  it("preserves omp's enum order and layer when the setting is published", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "providers.openrouterVariant": entry(
              "nitro",
              "enum",
              "OpenRouter route",
            ),
          },
          pristine: {
            "providers.openrouterVariant": entry(
              "auto",
              "enum",
              "OpenRouter route",
            ),
          },
          human: "providers.openrouterVariant = nitro (auto|nitro|floor)",
        },
        null,
      ),
    );

    expect(
      snapshot.entries.find((e) => e.key === "providers.openrouterVariant"),
    ).toMatchObject({
      value: "nitro",
      options: ["auto", "nitro", "floor"],
      layer: "global",
    });
  });
});

it("isolates both Windows home variables from the real profile", () => {
  expect(
    pristineEnvironment(
      "C:\\Temp\\pristine",
      {
        HOME: "C:\\Users\\real",
        USERPROFILE: "C:\\Users\\real",
        HOMEDRIVE: "C:",
        HOMEPATH: "\\Users\\real",
        PATH: "C:\\Windows",
      },
      "win32",
    ),
  ).toEqual({
    HOME: "C:\\Temp\\pristine",
    USERPROFILE: "C:\\Temp\\pristine",
    PATH: "C:\\Windows",
  });
});

it("preserves Unix HOME-only isolation", () => {
  expect(
    pristineEnvironment(
      "/tmp/pristine",
      { HOME: "/home/real", USERPROFILE: "kept" },
      "linux",
    ),
  ).toEqual({ HOME: "/tmp/pristine", USERPROFILE: "kept" });
});

it.runIf(process.platform === "win32")(
  "runs the pristine config read under a temporary Windows profile",
  async () => {
    let pristineEnv: NodeJS.ProcessEnv | null = null;
    const run: OmpConfigRunner = async (args, opts) => {
      if (
        args.includes("--json") &&
        opts.env.USERPROFILE !== process.env.USERPROFILE
      ) {
        pristineEnv = opts.env;
      }
      return args.includes("--json") ? JSON.stringify({}) : "";
    };
    await readOmpSettings({ ompPath: OMP, projectCwd: null }, run);
    expect(pristineEnv).not.toBeNull();
    expect(pristineEnv!.USERPROFILE).toBe(pristineEnv!.HOME);
    expect(pristineEnv).not.toHaveProperty("HOMEDRIVE");
    expect(pristineEnv).not.toHaveProperty("HOMEPATH");
  },
);

describe("parseEnumOptions", () => {
  it("reads enum members and ignores type placeholders", () => {
    const text = [
      "advisor.syncBacklog = off (off|1|3|5)",
      "advisor.enabled = true (boolean)",
      "advisor.immuneTurns = 3 (number)",
      "unrelated.key = x (a|b)",
      "not a setting line",
    ].join("\n");
    const options = parseEnumOptions(text, [
      "advisor.syncBacklog",
      "advisor.enabled",
      "advisor.immuneTurns",
    ]);
    expect(options["advisor.syncBacklog"]).toEqual(["off", "1", "3", "5"]);
    expect(options["advisor.enabled"]).toBeNull();
    expect(options["advisor.immuneTurns"]).toBeNull();
    // Keys outside the request never appear, even when omp prints them.
    expect(Object.keys(options)).not.toContain("unrelated.key");
  });

  it("parses enum members from colorized output (issue #812)", () => {
    // The real shape of a FORCE_COLOR=1 `omp config list` line: escapes wrap
    // the key and value, and a trailing ESC[22m sits after the closing paren
    // where LIST_LINE_RE's `\\s*$` would otherwise reject the line.
    const text =
      "\x1b[37mlive.voice\x1b[39m = \x1b[33msol\x1b[39m " +
      "\x1b[2m(arbor|breeze|cove|ember|juniper|maple|sol|spruce|vale)\x1b[22m";
    expect(parseEnumOptions(text, ["live.voice"])["live.voice"]).toEqual([
      "arbor",
      "breeze",
      "cove",
      "ember",
      "juniper",
      "maple",
      "sol",
      "spruce",
      "vale",
    ]);
  });
});

describe("writeOmpSetting", () => {
  it("refuses an unlisted key without invoking the runner", async () => {
    const run = fakeRunner({ global: {}, pristine: {} }, null);
    await expect(
      writeOmpSetting(
        { ompPath: OMP, key: "apiKeys.openai", value: "secret" },
        run,
      ),
    ).rejects.toThrow(
      /refusing to write unlisted omp setting: apiKeys\.openai/,
    );
    expect(run.calls).toBe(0);
  });

  it("admits the capability mirror keys — and still refuses strangers", async () => {
    // The scope catalogs (issue #383) widened the boundary with the skills
    // and tool-gate keys; everything else must still fail closed.
    for (const key of ["skills.ignoredSkills", "skills.enablePiProject", "bash.enabled", "security.enabled"]) {
      const run = fakeRunner({ global: {}, pristine: {} }, null);
      await writeOmpSetting({ ompPath: OMP, key, value: true }, run);
      expect(run.calls).toBeGreaterThan(0);
    }
    const run = fakeRunner({ global: {}, pristine: {} }, null);
    await expect(
      writeOmpSetting({ ompPath: OMP, key: "skills.someFutureKey", value: true }, run),
    ).rejects.toThrow(/refusing to write unlisted omp setting/);
    expect(run.calls).toBe(0);
  });

  it("admits the #1206 array and record keys to the write boundary", async () => {
    // Both editors commit whole-list / whole-record writes through the same
    // global `omp config set` path scalars use.
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: UNPAUSED_PROVIDERS_KEY, value: ["google-antigravity"] },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      UNPAUSED_PROVIDERS_KEY,
      JSON.stringify(["google-antigravity"]),
      "--json",
    ]);
    await writeOmpSetting(
      { ompPath: OMP, key: AGENT_PREWALK_AUTO_KEY, value: { scout: "on" } },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      AGENT_PREWALK_AUTO_KEY,
      JSON.stringify({ scout: "on" }),
      "--json",
    ]);
  });

  it("admits telemetry.otlpExportEnabled to the write boundary", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: OMP_TELEMETRY_EXPORT_KEY, value: false },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "telemetry.otlpExportEnabled",
      "false",
      "--json",
    ]);
  });

  it("admits bash.gitGuard to the write boundary (#832)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: BASH_GIT_GUARD_KEY, value: false },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", BASH_GIT_GUARD_KEY, "false", "--json"]);
  });

  it("admits advisor.continueSeverity to the write boundary (#882)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "advisor.continueSeverity", value: "blocker" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "advisor.continueSeverity",
      "blocker",
      "--json",
    ]);
  });

  it("admits async.widgets to the write boundary (#954)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "async.widgets", value: false },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "async.widgets", "false", "--json"]);
  });

  it("admits providers.openaiLiveSteering to the write boundary (#971)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.openaiLiveSteering", value: true },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "providers.openaiLiveSteering", "true", "--json"]);
  });

  it("admits task.workerThreads to the write boundary (#1067)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "task.workerThreads", value: 0 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "task.workerThreads", "0", "--json"]);
  });

  it("admits textVerbosity to the write boundary (#1063)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "textVerbosity", value: "medium" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "textVerbosity", "medium", "--json"]);
  });

  it("admits providers.openaiResponsesWebsockets to the write boundary (#1068)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.openaiResponsesWebsockets", value: true },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "providers.openaiResponsesWebsockets",
      "true",
      "--json",
    ]);
  });

  it("admits edit.mode to the write boundary (#1069)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "edit.mode", value: "none" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "edit.mode", "none", "--json"]);
  });

  it("admits edit.magic.model to the write boundary (#1273)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "edit.magic.model", value: "@smol" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "edit.magic.model", "@smol", "--json"]);
  });

  it("admits the omp 19.1 mcp, binja and pty keys to the write boundary (#1275)", async () => {
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      calls.push([...args]);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "mcp.shared", value: false }, run);
    await writeOmpSetting({ ompPath: OMP, key: "mcp.idleStopMinutes", value: 10 }, run);
    await writeOmpSetting({ ompPath: OMP, key: "binja.installDir", value: "/opt/binja" }, run);
    await writeOmpSetting({ ompPath: OMP, key: "binja.installDir", value: "" }, run);
    await writeOmpSetting({ ompPath: OMP, key: "pty.notify", value: "off" }, run);
    expect(calls).toEqual([
      ["config", "set", "mcp.shared", "false", "--json"],
      ["config", "set", "mcp.idleStopMinutes", "10", "--json"],
      ["config", "set", "binja.installDir", "/opt/binja", "--json"],
      ["config", "set", "binja.installDir", "", "--json"],
      ["config", "set", "pty.notify", "off", "--json"],
    ]);
  });

  it("admits the omp 19.1.1 todo.backend and computer.takeover keys to the write boundary (#1292)", async () => {
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      calls.push([...args]);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "todo.backend", value: "linear" }, run);
    await writeOmpSetting({ ompPath: OMP, key: "computer.takeover", value: "always" }, run);
    expect(calls).toEqual([
      ["config", "set", "todo.backend", "linear", "--json"],
      ["config", "set", "computer.takeover", "always", "--json"],
    ]);
  });

  it("admits the omp 19.2 vim, eval-tools and cross-instance keys to the write boundary (#1335)", async () => {
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      calls.push([...args]);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "tui.vimStartMode", value: "normal" }, run);
    await writeOmpSetting({ ompPath: OMP, key: "tui.vimShowCommand", value: false }, run);
    await writeOmpSetting({ ompPath: OMP, key: "tui.vimYankToClipboard", value: true }, run);
    await writeOmpSetting({ ompPath: OMP, key: "eval.tools.enabled", value: true }, run);
    await writeOmpSetting({ ompPath: OMP, key: "task.crossInstance", value: false }, run);
    expect(calls).toEqual([
      ["config", "set", "tui.vimStartMode", "normal", "--json"],
      ["config", "set", "tui.vimShowCommand", "false", "--json"],
      ["config", "set", "tui.vimYankToClipboard", "true", "--json"],
      ["config", "set", "eval.tools.enabled", "true", "--json"],
      ["config", "set", "task.crossInstance", "false", "--json"],
    ]);
  });

  it("admits the omp 19.2 prewalk escalation keys to the write boundary (#1338)", async () => {
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      calls.push([...args]);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "prewalk.auto", value: "escalate" }, run);
    await writeOmpSetting({ ompPath: OMP, key: "prewalk.autoTarget", value: "@initial" }, run);
    expect(calls).toEqual([
      ["config", "set", "prewalk.auto", "escalate", "--json"],
      ["config", "set", "prewalk.autoTarget", "@initial", "--json"],
    ]);
  });

  it("admits the omp 19.3 keys to the write boundary (#1418)", async () => {
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      calls.push([...args]);
      return "";
    };
    const writes: Array<[string, OmpSettingValue]> = [
      ["compaction.summaryMaxTokens", 12000],
      ["find.timeoutMs", 60000],
      ["wait.idleTimeout", "none"],
      ["images.questionRouting", "active"],
      ["codexResets.expirySalvage", false],
      ["git.childRepoDiscovery", false],
      ["display.toolActivity", "concise"],
      ["tools.commandNotices", true],
      ["startup.modelScopeNotice", true],
      ["completion.notify", "off"],
      ["tui.showLinkUrl", false],
      ["tui.screen", "fullscreen"],
    ];
    for (const [key, value] of writes) {
      await writeOmpSetting({ ompPath: OMP, key, value }, run);
    }
    expect(calls).toEqual(
      writes.map(([key, value]) => [
        "config",
        "set",
        key,
        typeof value === "string" ? value : String(value),
        "--json",
      ]),
    );
  });

  it("admits both composer prediction keys to the write boundary (#1030)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: COMPOSER_PREDICTIONS_KEY, value: true },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      COMPOSER_PREDICTIONS_KEY,
      "true",
      "--json",
    ]);
    await writeOmpSetting(
      {
        ompPath: OMP,
        key: COMPOSER_PREDICTION_ALTERNATIVES_KEY,
        value: true,
      },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      COMPOSER_PREDICTION_ALTERNATIVES_KEY,
      "true",
      "--json",
    ]);
  });

  it("admits sharpshooter.minPromptLength and statusLine.segmentOptions to the write boundary (#887)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "sharpshooter.minPromptLength", value: 16 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "sharpshooter.minPromptLength",
      "16",
      "--json",
    ]);
    await writeOmpSetting(
      {
        ompPath: OMP,
        key: "statusLine.segmentOptions",
        value: { pi: { showProfile: false } },
      },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "statusLine.segmentOptions",
      '{"pi":{"showProfile":false}}',
      "--json",
    ]);
    // The widened allowlist must still fail closed on strangers.
    const run = fakeRunner({ global: {}, pristine: {} }, null);
    await expect(
      writeOmpSetting(
        { ompPath: OMP, key: "statusLine.someFutureKey", value: true },
        run,
      ),
    ).rejects.toThrow(/refusing to write unlisted omp setting/);
    expect(run.calls).toBe(0);
  });

  it("refuses a missing binary without invoking the runner", async () => {
    const run = fakeRunner({ global: {}, pristine: {} }, null);
    await expect(
      writeOmpSetting(
        { ompPath: null, key: "advisor.enabled", value: true },
        run,
      ),
    ).rejects.toThrow("omp binary not found");
    expect(run.calls).toBe(0);
  });

  it("sends modelRoles to omp as a JSON string", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      {
        ompPath: OMP,
        key: OMP_MODEL_ROLES_KEY,
        value: { advisor: "x/adv", tiny: "y/tiny" },
      },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "modelRoles",
      '{"advisor":"x/adv","tiny":"y/tiny"}',
      "--json",
    ]);
  });

  it("serializes booleans as omp's own literals", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "advisor.enabled", value: false },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen[3]).toBe("false");
  });

  it("allowlists and serializes the OpenRouter variant", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.openrouterVariant", value: "nitro" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "providers.openrouterVariant",
      "nitro",
      "--json",
    ]);
  });

  it("allowlists live.voice for the realtime voice timbre (issue #802)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "live.voice", value: "juniper" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "live.voice", "juniper", "--json"]);
  });

  it("allowlists the speech speed keys (issue #836)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "speech.speed", value: 1.5 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "speech.speed", "1.5", "--json"]);
    await writeOmpSetting(
      { ompPath: OMP, key: "tts.localSpeed", value: 0.5 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "tts.localSpeed", "0.5", "--json"]);
  });

  it("allowlists contextFiles.extra and serializes the array as JSON (issue #837)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: CONTEXT_FILES_EXTRA_KEY, value: ["AGENTS.local.md"] },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "contextFiles.extra",
      '["AGENTS.local.md"]',
      "--json",
    ]);
  });

  it("allowlists tools.restrictedFolders and serializes the array as JSON (issue #951)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: RESTRICTED_FOLDERS_KEY, value: ["~/secrets"] },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", "tools.restrictedFolders", '["~/secrets"]', "--json"]);
  });

  it("puts a negative number after `--` so omp's CLI does not read it as a flag (issue #105)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.streamIdleTimeoutSeconds", value: -1 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual([
      "config",
      "set",
      "providers.streamIdleTimeoutSeconds",
      "--json",
      "--",
      "-1",
    ]);
  });

  it("allowlists task.maxConcurrency and puts the number in argv bare", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: OMP_MAX_CONCURRENCY_KEY, value: 8 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", OMP_MAX_CONCURRENCY_KEY, "8", "--json"]);
  });

  it("puts a fractional spend cap in argv bare (#952)", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: SESSION_MAX_COST_KEY, value: 2.5 },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", SESSION_MAX_COST_KEY, "2.5", "--json"]);
  });

  it("writes the python.interpreter empty-string auto-detect sentinel verbatim", async () => {
    let seen: readonly string[] = [];
    await writeOmpSetting(
      { ompPath: OMP, key: PYTHON_INTERPRETER_KEY, value: "" },
      async (args) => {
        seen = args;
        return "";
      },
    );
    expect(seen).toEqual(["config", "set", PYTHON_INTERPRETER_KEY, "", "--json"]);
  });

  it("propagates omp's stderr message unchanged", async () => {
    await expect(
      writeOmpSetting(
        { ompPath: OMP, key: "advisor.syncBacklog", value: "nope" },
        async () => {
          throw new Error("Invalid value: nope. Valid values: off, 1, 3, 5");
        },
      ),
    ).rejects.toThrow("Invalid value: nope. Valid values: off, 1, 3, 5");
  });
});

describe("resetOmpSetting", () => {
  it("refuses an unlisted key without invoking the runner", async () => {
    const run = fakeRunner({ global: {}, pristine: {} }, null);
    await expect(
      resetOmpSetting({ ompPath: OMP, key: "apiKeys.openai" }, run),
    ).rejects.toThrow(/refusing to reset unlisted omp setting: apiKeys\.openai/);
    expect(run.calls).toBe(0);
  });

  it("runs `omp config reset <key> --json`", async () => {
    let seen: readonly string[] = [];
    await resetOmpSetting({ ompPath: OMP, key: SESSION_MAX_COST_KEY }, async (args) => {
      seen = args;
      return "";
    });
    expect(seen).toEqual(["config", "reset", "session.maxCost", "--json"]);
  });

  it("propagates omp's stderr message unchanged", async () => {
    await expect(
      resetOmpSetting({ ompPath: OMP, key: SESSION_MAX_COST_KEY }, async () => {
        throw new Error("Unknown setting: session.maxCost");
      }),
    ).rejects.toThrow("Unknown setting: session.maxCost");
  });
});

describe("readWebSearchProviders", () => {
  /**
   * A trimmed `omp models --kind search --json` from v18.3.2 — the real
   * row shape minus the cost/context fields — plus the junk rows that
   * exercise the drop rules: wrong kind, wrong provider, non-string id,
   * and a duplicate.
   */
  const CATALOG_18_3_2 = JSON.stringify({
    models: [
      { provider: "web", kind: "search", id: "brave", selector: "web/brave", name: "Brave" },
      { provider: "web", kind: "search", id: "duckduckgo", selector: "web/duckduckgo", name: "DuckDuckGo" },
      { provider: "anthropic", kind: "chat", id: "claude", selector: "anthropic/claude", name: "Claude" },
      { provider: "web", kind: "search", id: "exa", selector: "web/exa", name: "Exa" },
      { provider: "local", kind: "search", id: "ollama-web", selector: "local/ollama-web", name: "Ollama web" },
      { provider: "web", kind: "search", id: 42, selector: "web/42", name: "Junk" },
      { provider: "web", kind: "search", id: "brave", selector: "web/brave", name: "Brave again" },
      { provider: "web", kind: "search", id: "perplexity", selector: "web/perplexity", name: "Perplexity" },
    ],
  });

  const FAILURE = {
    providers: [],
    discovered: false,
    error: "this omp did not publish a provider list",
  };

  interface Probe {
    calls: { args: readonly string[]; env: NodeJS.ProcessEnv }[];
  }

  /**
   * A recording runner: `fakeRunner` routes on `--json`, which would send
   * this read's args down its config branch, so discovery records instead.
   */
  function probeRunner(
    respond: () => Promise<string>,
  ): OmpConfigRunner & Probe {
    const calls: Probe["calls"] = [];
    const run = async (
      args: readonly string[],
      opts: { cwd: string; env: NodeJS.ProcessEnv },
    ): Promise<string> => {
      calls.push({ args, env: opts.env });
      return respond();
    };
    return Object.assign(run, { calls });
  }

  it("reads the ids in catalog order, dropping rows that are not web/search", async () => {
    const run = probeRunner(() => Promise.resolve(CATALOG_18_3_2));
    expect(await readWebSearchProviders({ ompPath: OMP }, run)).toEqual({
      providers: ["brave", "duckduckgo", "exa", "perplexity"],
      discovered: true,
      error: null,
    });
  });

  it("probes under a replaced HOME, never a credential-carrying env", async () => {
    const run = probeRunner(() => Promise.resolve(CATALOG_18_3_2));
    await readWebSearchProviders({ ompPath: OMP }, run);
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]?.args).toEqual(["models", "--kind", "search", "--json"]);
    expect(run.calls[0]?.env.HOME).not.toBe(process.env.HOME);
  });

  it("degrades to the synthetic reason, never omp's message, when the catalog read fails", async () => {
    const unparseable = await readWebSearchProviders(
      { ompPath: OMP },
      probeRunner(() => Promise.resolve("<html>not json</html>")),
    );
    expect(unparseable).toEqual(FAILURE);
    const rejected = await readWebSearchProviders(
      { ompPath: OMP },
      probeRunner(() =>
        Promise.reject(new Error("Error: command models not found\nUSAGE\n$ omp models")),
      ),
    );
    expect(rejected).toEqual(FAILURE);
  });

  it("spawns nothing without an omp binary", async () => {
    const run = probeRunner(() => Promise.resolve(CATALOG_18_3_2));
    expect(await readWebSearchProviders({ ompPath: null }, run)).toEqual({
      providers: [],
      discovered: false,
      error: "omp binary not found",
    });
    expect(run.calls).toEqual([]);
  });

  it("carries providers.webSearchOrder in the settings snapshot", async () => {
    const order = entry(["brave"], "array", "Prioritized providers for the web_search tool");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "providers.webSearchOrder": order },
          pristine: { "providers.webSearchOrder": entry([], "array", "") },
        },
        null,
      ),
    );
    expect(snapshot.entries.find((e) => e.key === "providers.webSearchOrder")).toMatchObject({
      type: "array",
      description: "Prioritized providers for the web_search tool",
      value: ["brave"],
      layer: "global",
    });
  });

  it("carries contextFiles.extra in the settings snapshot (issue #837)", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [CONTEXT_FILES_EXTRA_KEY]: entry(["AGENTS.local.md"], "array", ""),
          },
          pristine: { [CONTEXT_FILES_EXTRA_KEY]: entry([], "array", "") },
        },
        null,
      ),
    );
    expect(snapshot.entries.find((e) => e.key === CONTEXT_FILES_EXTRA_KEY)).toMatchObject({
      type: "array",
      value: ["AGENTS.local.md"],
      layer: "global",
    });
  });

  it("drops the key when a fictional omp stops publishing it", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: { "advisor.enabled": entry(true) }, pristine: {} }, null),
    );
    expect(snapshot.entries.some((e) => e.key === "providers.webSearchOrder")).toBe(false);
  });

  it("carries the compaction model-threshold keys in the settings snapshot", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "compaction.modelThresholds": entry({ "anthropic/claude-sonnet-4-5": 400000 }, "record", ""),
            "compaction.modelThresholdsEnabled": entry(true, "boolean", ""),
          },
          pristine: {
            "compaction.modelThresholds": entry({}, "record", ""),
            "compaction.modelThresholdsEnabled": entry(true, "boolean", ""),
          },
        },
        null,
      ),
    );
    expect(snapshot.entries.find((e) => e.key === "compaction.modelThresholds")).toMatchObject({
      type: "record",
      value: { "anthropic/claude-sonnet-4-5": 400000 },
      layer: "global",
    });
    expect(
      snapshot.entries.find((e) => e.key === "compaction.modelThresholdsEnabled"),
    ).toMatchObject({ type: "boolean", value: true });
  });

  it("reads and writes omp 19.4 keys (task.maxRecursionDepth, act.enabled, tui.codeFrame) and skips absent ones on older binaries (#1481)", async () => {
    const human = [
      "act.enabled = auto (auto|on|off)",
      "task.maxRecursionDepth = 1",
      "tui.codeFrame = false",
    ].join("\n");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "task.maxRecursionDepth": entry(2, "number", "Max subagent recursion depth"),
            "act.enabled": entry("on", "enum", "Enable act judge"),
            "tui.codeFrame": entry(true, "boolean", "Dashed code frames"),
          },
          pristine: {
            "task.maxRecursionDepth": entry(1, "number", "Max subagent recursion depth"),
            "act.enabled": entry("auto", "enum", "Enable act judge"),
            "tui.codeFrame": entry(false, "boolean", "Dashed code frames"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.entries.find((e) => e.key === "task.maxRecursionDepth")).toMatchObject({
      type: "number",
      value: 2,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "act.enabled")).toMatchObject({
      type: "enum",
      value: "on",
      options: ["auto", "on", "off"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tui.codeFrame")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "task.maxRecursionDepth", value: -1 }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "task.maxRecursionDepth", value: 2 }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "act.enabled", value: "off" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "tui.codeFrame", value: true }, writeRunner);
    expect(writes).toEqual([
      ["config", "set", "task.maxRecursionDepth", "--json", "--", "-1"],
      ["config", "set", "task.maxRecursionDepth", "2", "--json"],
      ["config", "set", "act.enabled", "off", "--json"],
      ["config", "set", "tui.codeFrame", "true", "--json"],
    ]);

    // Older binary that publishes neither act.enabled nor tui.codeFrame skips both cleanly.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: { "task.maxRecursionDepth": entry(2, "number", "Max depth") },
          pristine: { "task.maxRecursionDepth": entry(2, "number", "Max depth") },
        },
        null,
      ),
    );
    expect(older.entries.find((e) => e.key === "task.maxRecursionDepth")?.value).toBe(2);
    expect(older.entries.find((e) => e.key === "act.enabled")).toBeUndefined();
    expect(older.entries.find((e) => e.key === "tui.codeFrame")).toBeUndefined();
  });

  it("reads and writes omp 19.4.1 keys (hindsight.mentalModelMaxTokens, ssh.multiplexing, gitlab.enabled, tier.devin, speech.cloud, auth.encrypt, toolInterceptor.*) (#1511)", async () => {
    const rules = [{ tools: ["eval"], message: "use read" }];
    const human = ["tier.devin = none (none|priority)"].join("\n");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "hindsight.mentalModelMaxTokens": entry(undefined, "number", ""),
            "ssh.multiplexing": entry(true, "boolean", "SSH ControlMaster sharing"),
            "gitlab.enabled": entry(false, "boolean", "Enable the gitlab tool"),
            "tier.devin": entry("priority", "enum", "Devin processing tier"),
            [SPEECH_CLOUD_SETTING_KEY]: entry(false, "boolean", "Cloud speech vocalization"),
            [AUTH_ENCRYPT_KEY]: entry(undefined, "boolean", ""),
            [TOOL_INTERCEPTOR_ENABLED_KEY]: entry(true, "boolean", "Block intercepted tool calls"),
            [TOOL_INTERCEPTOR_RULES_KEY]: entry(rules, "array", ""),
          },
          pristine: {
            "hindsight.mentalModelMaxTokens": entry(undefined, "number", ""),
            "ssh.multiplexing": entry(true, "boolean", "SSH ControlMaster sharing"),
            "gitlab.enabled": entry(false, "boolean", "Enable the gitlab tool"),
            "tier.devin": entry("none", "enum", "Devin processing tier"),
            [SPEECH_CLOUD_SETTING_KEY]: entry(false, "boolean", "Cloud speech vocalization"),
            [AUTH_ENCRYPT_KEY]: entry(undefined, "boolean", ""),
            [TOOL_INTERCEPTOR_ENABLED_KEY]: entry(false, "boolean", "Block intercepted tool calls"),
            [TOOL_INTERCEPTOR_RULES_KEY]: entry([], "array", ""),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "hindsight.mentalModelMaxTokens")).toMatchObject({
      type: "number",
      value: undefined,
      layer: "default",
    });
    expect(snapshot.entries.find((e) => e.key === "ssh.multiplexing")).toMatchObject({
      type: "boolean",
      value: true,
    });
    // gitlab.enabled is both a Tools-group key and a tool-gate key; the
    // deduplicated ALLOWED_KEYS must emit it exactly once.
    expect(
      snapshot.entries.filter((e) => e.key === "gitlab.enabled"),
    ).toHaveLength(1);
    expect(snapshot.entries.find((e) => e.key === "tier.devin")).toMatchObject({
      type: "enum",
      value: "priority",
      options: ["none", "priority"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === SPEECH_CLOUD_SETTING_KEY)).toMatchObject({
      type: "boolean",
      value: false,
    });
    expect(snapshot.entries.find((e) => e.key === AUTH_ENCRYPT_KEY)).toMatchObject({
      type: "boolean",
      value: undefined,
      layer: "default",
    });
    expect(snapshot.entries.find((e) => e.key === TOOL_INTERCEPTOR_ENABLED_KEY)).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === TOOL_INTERCEPTOR_RULES_KEY)).toMatchObject({
      type: "array",
      value: rules,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "hindsight.mentalModelMaxTokens", value: 4096 }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "ssh.multiplexing", value: false }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "gitlab.enabled", value: true }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "tier.devin", value: "priority" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: SPEECH_CLOUD_SETTING_KEY, value: true }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: AUTH_ENCRYPT_KEY, value: true }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: TOOL_INTERCEPTOR_ENABLED_KEY, value: false }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: TOOL_INTERCEPTOR_RULES_KEY, value: rules }, writeRunner);
    expect(writes).toEqual([
      ["config", "set", "hindsight.mentalModelMaxTokens", "4096", "--json"],
      ["config", "set", "ssh.multiplexing", "false", "--json"],
      ["config", "set", "gitlab.enabled", "true", "--json"],
      ["config", "set", "tier.devin", "priority", "--json"],
      ["config", "set", SPEECH_CLOUD_SETTING_KEY, "true", "--json"],
      ["config", "set", AUTH_ENCRYPT_KEY, "true", "--json"],
      ["config", "set", TOOL_INTERCEPTOR_ENABLED_KEY, "false", "--json"],
      ["config", "set", TOOL_INTERCEPTOR_RULES_KEY, JSON.stringify(rules), "--json"],
    ]);

    await resetOmpSetting({ ompPath: OMP, key: AUTH_ENCRYPT_KEY }, writeRunner);
    await resetOmpSetting({ ompPath: OMP, key: TOOL_INTERCEPTOR_RULES_KEY }, writeRunner);
    expect(writes.slice(-2)).toEqual([
      ["config", "reset", AUTH_ENCRYPT_KEY, "--json"],
      ["config", "reset", TOOL_INTERCEPTOR_RULES_KEY, "--json"],
    ]);

    // An older binary publishing none of the eight keys emits no rows for them.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "hindsight.mentalModelMaxTokens",
      "ssh.multiplexing",
      "gitlab.enabled",
      "tier.devin",
      SPEECH_CLOUD_SETTING_KEY,
      AUTH_ENCRYPT_KEY,
      TOOL_INTERCEPTOR_ENABLED_KEY,
      TOOL_INTERCEPTOR_RULES_KEY,
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads and writes omp 19.4.2 keys (input.confirmExit, secrets.enabled, providers.openaiExternalWebAccess, prewalk.escalateTimeoutMs) and skips absent ones on older binaries (#1552)", async () => {
    const human = [
      "input.confirmExit = off (off|double|confirm)",
      "secrets.enabled = auto (auto|on|off)",
    ].join("\n");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "input.confirmExit": entry("double", "enum", "Exit Confirmation"),
            "secrets.enabled": entry("on", "enum", "Hide Secrets"),
            "providers.openaiExternalWebAccess": entry(false, "boolean", "OpenAI Live Web Search"),
            "prewalk.escalateTimeoutMs": entry(2000, "number", "Escalate judge timeout"),
          },
          pristine: {
            "input.confirmExit": entry("off", "enum", "Exit Confirmation"),
            "secrets.enabled": entry("auto", "enum", "Hide Secrets"),
            "providers.openaiExternalWebAccess": entry(true, "boolean", "OpenAI Live Web Search"),
            "prewalk.escalateTimeoutMs": entry(1000, "number", "Escalate judge timeout"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "input.confirmExit")).toMatchObject({
      type: "enum",
      value: "double",
      options: ["off", "double", "confirm"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "secrets.enabled")).toMatchObject({
      type: "enum",
      value: "on",
      options: ["auto", "on", "off"],
      layer: "global",
    });
    expect(
      snapshot.entries.find((e) => e.key === "providers.openaiExternalWebAccess"),
    ).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "prewalk.escalateTimeoutMs")).toMatchObject({
      type: "number",
      value: 2000,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "input.confirmExit", value: "confirm" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "secrets.enabled", value: "off" }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.openaiExternalWebAccess", value: false },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "prewalk.escalateTimeoutMs", value: 2000 }, writeRunner);
    expect(writes).toEqual([
      ["config", "set", "input.confirmExit", "confirm", "--json"],
      ["config", "set", "secrets.enabled", "off", "--json"],
      ["config", "set", "providers.openaiExternalWebAccess", "false", "--json"],
      ["config", "set", "prewalk.escalateTimeoutMs", "2000", "--json"],
    ]);

    // An older binary publishing none of the four keys emits no rows for them.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "input.confirmExit",
      "secrets.enabled",
      "providers.openaiExternalWebAccess",
      "prewalk.escalateTimeoutMs",
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads and writes omp 19.4.3 keys (#1576: input.confirmClear/confirmInterrupt, tools.approvalKeys, thinkingProgressUpdates, providers.anthropic.cacheKeepalive, tui.titlePrefix, live.sleepPrevention, task.peerMessaging, launch.ownerNotifications, lsp project-trust gates, eval.workpool.freshAgents) and skips absent ones on older binaries", async () => {
    const human = [
      "input.confirmClear = off (off|double|confirm)",
      "tools.approvalKeys = default (default|strict)",
      "live.sleepPrevention = off (off|idle|display)",
    ].join("\n");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "input.confirmClear": entry("double", "enum", "Clear Confirmation"),
            "input.confirmInterrupt": entry(true, "boolean", "Confirm Stopping a Turn"),
            "tools.approvalKeys": entry("strict", "enum", "Approval Keys"),
            "thinkingProgressUpdates": entry(true, "boolean", "Progress updates instead of summaries"),
            "providers.anthropic.cacheKeepalive": entry(false, "boolean", "Anthropic Cache Keepalive"),
            "tui.titlePrefix": entry("🔵", "string", "Terminal Title Prefix"),
            "live.sleepPrevention": entry("idle", "enum", "Live Sleep Prevention"),
            "task.peerMessaging": entry(false, "boolean", "Subagent Messaging"),
            "launch.ownerNotifications": entry(false, "boolean", "Service Notifications"),
            "lsp.projectConfig": entry(false, "boolean", "Project LSP Config"),
            "lsp.localBinaries": entry(true, "boolean", "Project-Local LSP Binaries"),
            "lsp.workspaceDiagnostics": entry(false, "boolean", "Workspace Diagnostics"),
            "eval.workpool.freshAgents": entry(true, "boolean", "Fresh Workpool Agents"),
          },
          pristine: {
            "input.confirmClear": entry("off", "enum", "Clear Confirmation"),
            "input.confirmInterrupt": entry(false, "boolean", "Confirm Stopping a Turn"),
            "tools.approvalKeys": entry("default", "enum", "Approval Keys"),
            "thinkingProgressUpdates": entry(false, "boolean", "Progress updates instead of summaries"),
            "providers.anthropic.cacheKeepalive": entry(false, "boolean", "Anthropic Cache Keepalive"),
            "tui.titlePrefix": entry("", "string", "Terminal Title Prefix"),
            "live.sleepPrevention": entry("off", "enum", "Live Sleep Prevention"),
            "task.peerMessaging": entry(true, "boolean", "Subagent Messaging"),
            "launch.ownerNotifications": entry(true, "boolean", "Service Notifications"),
            "lsp.projectConfig": entry(true, "boolean", "Project LSP Config"),
            "lsp.localBinaries": entry(true, "boolean", "Project-Local LSP Binaries"),
            "lsp.workspaceDiagnostics": entry(true, "boolean", "Workspace Diagnostics"),
            "eval.workpool.freshAgents": entry(false, "boolean", "Fresh Workpool Agents"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "input.confirmClear")).toMatchObject({
      type: "enum",
      value: "double",
      options: ["off", "double", "confirm"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "input.confirmInterrupt")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.approvalKeys")).toMatchObject({
      type: "enum",
      value: "strict",
      options: ["default", "strict"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "thinkingProgressUpdates")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(
      snapshot.entries.find((e) => e.key === "providers.anthropic.cacheKeepalive"),
    ).toMatchObject({
      type: "boolean",
      value: false,
      layer: "default",
    });
    expect(snapshot.entries.find((e) => e.key === "tui.titlePrefix")).toMatchObject({
      type: "string",
      value: "🔵",
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "live.sleepPrevention")).toMatchObject({
      type: "enum",
      value: "idle",
      options: ["off", "idle", "display"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "task.peerMessaging")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "launch.ownerNotifications")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    for (const key of ["lsp.projectConfig", "lsp.localBinaries", "lsp.workspaceDiagnostics"]) {
      expect(snapshot.entries.find((e) => e.key === key), key).toBeDefined();
    }
    expect(snapshot.entries.find((e) => e.key === "eval.workpool.freshAgents")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "input.confirmClear", value: "confirm" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "input.confirmInterrupt", value: true }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "tools.approvalKeys", value: "strict" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "thinkingProgressUpdates", value: true }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.anthropic.cacheKeepalive", value: true },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "tui.titlePrefix", value: "" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "live.sleepPrevention", value: "display" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "task.peerMessaging", value: false }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "launch.ownerNotifications", value: false }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "lsp.workspaceDiagnostics", value: false }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "eval.workpool.freshAgents", value: true }, writeRunner);
    expect(writes).toEqual([
      ["config", "set", "input.confirmClear", "confirm", "--json"],
      ["config", "set", "input.confirmInterrupt", "true", "--json"],
      ["config", "set", "tools.approvalKeys", "strict", "--json"],
      ["config", "set", "thinkingProgressUpdates", "true", "--json"],
      ["config", "set", "providers.anthropic.cacheKeepalive", "true", "--json"],
      ["config", "set", "tui.titlePrefix", "", "--json"],
      ["config", "set", "live.sleepPrevention", "display", "--json"],
      ["config", "set", "task.peerMessaging", "false", "--json"],
      ["config", "set", "launch.ownerNotifications", "false", "--json"],
      ["config", "set", "lsp.workspaceDiagnostics", "false", "--json"],
      ["config", "set", "eval.workpool.freshAgents", "true", "--json"],
    ]);

    // An older binary publishing none of the thirteen keys emits no rows.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "input.confirmClear",
      "input.confirmInterrupt",
      "tools.approvalKeys",
      "thinkingProgressUpdates",
      "providers.anthropic.cacheKeepalive",
      "tui.titlePrefix",
      "live.sleepPrevention",
      "task.peerMessaging",
      "launch.ownerNotifications",
      "lsp.projectConfig",
      "lsp.localBinaries",
      "lsp.workspaceDiagnostics",
      "eval.workpool.freshAgents",
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads and writes the omp 19.4.7 key (#1613: exa.searchMode) and skips it on an older binary", async () => {
    const human = "exa.searchMode = lite (lite|full)";
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "exa.searchMode": entry("full", "enum", "Exa Search Mode"),
          },
          pristine: {
            "exa.searchMode": entry("lite", "enum", "Exa Search Mode"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "exa.searchMode")).toMatchObject({
      type: "enum",
      value: "full",
      options: ["lite", "full"],
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "exa.searchMode", value: "lite" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "exa.searchMode", value: "full" }, writeRunner);
    expect(writes).toEqual([
      ["config", "set", "exa.searchMode", "lite", "--json"],
      ["config", "set", "exa.searchMode", "full", "--json"],
    ]);

    // A binary below 19.4.7 publishes no such key: no row, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === "exa.searchMode")).toBeUndefined();
  });

  it("reads and writes the omp 19.4.3 array rosters and effort record (#1576: mcp.allowedServers, mcp.acpServers, eval.envPassthrough.names/prefixes, task.maxEffortByModel) whole-value, and hides them on older binaries", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [MCP_ALLOWED_SERVERS_KEY]: entry(["context7"], "array", "Allowed MCP servers"),
            [MCP_ACP_SERVERS_KEY]: entry([], "array", "ACP MCP servers"),
            [EVAL_ENV_PASSTHROUGH_NAMES_KEY]: entry(["ST_AGENT"], "array", "Env passthrough names"),
            [EVAL_ENV_PASSTHROUGH_PREFIXES_KEY]: entry([], "array", "Env passthrough prefixes"),
            [TASK_MAX_EFFORT_BY_MODEL_KEY]: entry({ haiku: "medium" }, "record", "Per-model effort ceilings"),
          },
          pristine: {
            [MCP_ALLOWED_SERVERS_KEY]: entry([], "array", "Allowed MCP servers"),
            [MCP_ACP_SERVERS_KEY]: entry([], "array", "ACP MCP servers"),
            [EVAL_ENV_PASSTHROUGH_NAMES_KEY]: entry([], "array", "Env passthrough names"),
            [EVAL_ENV_PASSTHROUGH_PREFIXES_KEY]: entry([], "array", "Env passthrough prefixes"),
            [TASK_MAX_EFFORT_BY_MODEL_KEY]: entry({}, "record", "Per-model effort ceilings"),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === MCP_ALLOWED_SERVERS_KEY)).toMatchObject({
      type: "array",
      value: ["context7"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === TASK_MAX_EFFORT_BY_MODEL_KEY)).toMatchObject({
      type: "record",
      value: { haiku: "medium" },
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: MCP_ALLOWED_SERVERS_KEY, value: ["context7", "gh"] }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: MCP_ACP_SERVERS_KEY, value: [] }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: EVAL_ENV_PASSTHROUGH_NAMES_KEY, value: ["ST_AGENT"] },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: TASK_MAX_EFFORT_BY_MODEL_KEY, value: { haiku: "medium", gpt: "low" } },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", MCP_ALLOWED_SERVERS_KEY, JSON.stringify(["context7", "gh"]), "--json"],
      ["config", "set", MCP_ACP_SERVERS_KEY, "[]", "--json"],
      ["config", "set", EVAL_ENV_PASSTHROUGH_NAMES_KEY, JSON.stringify(["ST_AGENT"]), "--json"],
      [
        "config",
        "set",
        TASK_MAX_EFFORT_BY_MODEL_KEY,
        JSON.stringify({ haiku: "medium", gpt: "low" }),
        "--json",
      ],
    ]);

    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      MCP_ALLOWED_SERVERS_KEY,
      MCP_ACP_SERVERS_KEY,
      EVAL_ENV_PASSTHROUGH_NAMES_KEY,
      EVAL_ENV_PASSTHROUGH_PREFIXES_KEY,
      TASK_MAX_EFFORT_BY_MODEL_KEY,
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads and writes the omp 19.4.8 input.continueShortcuts roster (#1616) whole-array, and hides it on older binaries", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [INPUT_CONTINUE_SHORTCUTS_KEY]: entry([".", "c"], "array", "Continue Shortcuts"),
          },
          pristine: {
            [INPUT_CONTINUE_SHORTCUTS_KEY]: entry([".", "c"], "array", "Continue Shortcuts"),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === INPUT_CONTINUE_SHORTCUTS_KEY)).toMatchObject({
      type: "array",
      value: [".", "c"],
      layer: "default",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: INPUT_CONTINUE_SHORTCUTS_KEY, value: ["."] },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: INPUT_CONTINUE_SHORTCUTS_KEY, value: [] },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", INPUT_CONTINUE_SHORTCUTS_KEY, JSON.stringify(["."]), "--json"],
      ["config", "set", INPUT_CONTINUE_SHORTCUTS_KEY, "[]", "--json"],
    ]);

    // A binary below 19.4.8 publishes no such key: no row, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === INPUT_CONTINUE_SHORTCUTS_KEY)).toBeUndefined();
  });

  it("reads and writes the omp 19.4.5 usage.refreshInterval enum (#1608) and skips it on older binaries", async () => {
    const human = "usage.refreshInterval = 5m (30s|1m|5m|off)";
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "usage.refreshInterval": entry("1m", "enum", "Usage Refresh"),
          },
          pristine: {
            "usage.refreshInterval": entry("5m", "enum", "Usage Refresh"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "usage.refreshInterval")).toMatchObject({
      type: "enum",
      value: "1m",
      options: ["30s", "1m", "5m", "off"],
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: "usage.refreshInterval", value: "off" },
      writeRunner,
    );
    expect(writes).toEqual([["config", "set", "usage.refreshInterval", "off", "--json"]]);

    // An older binary (pre-19.4.5) publishing no key emits no row for it.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === "usage.refreshInterval")).toBeUndefined();
  });

  it("reads and writes the omp 19.4.9 keys (#1622: task.pendingJobs, task.agentMcp) and skips them on older binaries", async () => {
    const human = "task.pendingJobs = handoff (handoff|block)";
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "task.pendingJobs": entry("block", "enum", "Subagent Pending Jobs"),
            [TASK_AGENT_MCP_KEY]: entry({ scout: ["fs"] }, "record", "Agent MCP Servers"),
          },
          pristine: {
            "task.pendingJobs": entry("handoff", "enum", "Subagent Pending Jobs"),
            [TASK_AGENT_MCP_KEY]: entry({}, "record", "Agent MCP Servers"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "task.pendingJobs")).toMatchObject({
      type: "enum",
      value: "block",
      options: ["handoff", "block"],
      layer: "global",
    });
    // REPLACE-not-merge record: globalValue is what the section spreads writes onto.
    expect(snapshot.entries.find((e) => e.key === TASK_AGENT_MCP_KEY)).toMatchObject({
      type: "record",
      value: { scout: ["fs"] },
      globalValue: { scout: ["fs"] },
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "task.pendingJobs", value: "handoff" }, writeRunner);
    // The whole record rides every write; a per-agent edit is never a partial patch.
    await writeOmpSetting(
      { ompPath: OMP, key: TASK_AGENT_MCP_KEY, value: { scout: [], reviewer: "none" } },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "task.pendingJobs", "handoff", "--json"],
      [
        "config",
        "set",
        TASK_AGENT_MCP_KEY,
        JSON.stringify({ scout: [], reviewer: "none" }),
        "--json",
      ],
    ]);

    // A binary below 19.4.9 publishes none of these keys: no rows, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of ["task.pendingJobs", TASK_AGENT_MCP_KEY]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("excludes retired relocateForeignReasoning from read and write boundaries (#1721)", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            relocateForeignReasoning: entry(true, "boolean", "Carry Foreign Reasoning to Claude"),
          },
          pristine: {
            relocateForeignReasoning: entry(false, "boolean", "Carry Foreign Reasoning to Claude"),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "relocateForeignReasoning")).toBeUndefined();

    const invoked = vi.fn();
    await expect(
      writeOmpSetting(
        { ompPath: OMP, key: "relocateForeignReasoning", value: false },
        async () => {
          invoked();
          return "";
        },
      ),
    ).rejects.toThrow("refusing to write unlisted omp setting: relocateForeignReasoning");
    expect(invoked).not.toHaveBeenCalled();
  });

  it("reads and writes the omp 19.4.10 keys (#1666: maxIdleAgents, relayBrowser, predictionTimeoutMs, agentCacheRetentionOverrides, conversationTags) and skips them on older binaries", async () => {
    const human =
      "browser.relayBrowser = auto (auto|chrome|chrome-beta|chrome-dev|chrome-canary|chromium|brave|helium)\n" +
      "task.pendingJobs = handoff (handoff|block)";
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "task.maxIdleAgents": entry(4, "number", "Max Idle Agents"),
            "browser.relayBrowser": entry("brave", "enum", "Browser Relay Browser"),
            [COMPOSER_PREDICTION_TIMEOUT_MS_KEY]: entry(30000, "number", "Prediction Timeout"),
            [TASK_AGENT_CACHE_RETENTION_KEY]: entry({ reviewer: "short" }, "record", "Agent Cache Retention"),
            [HINDSIGHT_CONVERSATION_TAGS_KEY]: entry(["work"], "array", "Conversation Tags"),
          },
          pristine: {
            "task.maxIdleAgents": entry(16, "number", "Max Idle Agents"),
            "browser.relayBrowser": entry("auto", "enum", "Browser Relay Browser"),
            [COMPOSER_PREDICTION_TIMEOUT_MS_KEY]: entry(15000, "number", "Prediction Timeout"),
            [TASK_AGENT_CACHE_RETENTION_KEY]: entry({}, "record", "Agent Cache Retention"),
            [HINDSIGHT_CONVERSATION_TAGS_KEY]: entry([], "array", "Conversation Tags"),
          },
          human,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "task.maxIdleAgents")).toMatchObject({
      type: "number",
      value: 4,
      layer: "global",
    });
    // Enum members ride in from the human listing, scraped verbatim.
    expect(snapshot.entries.find((e) => e.key === "browser.relayBrowser")).toMatchObject({
      type: "enum",
      value: "brave",
      options: ["auto", "chrome", "chrome-beta", "chrome-dev", "chrome-canary", "chromium", "brave", "helium"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === COMPOSER_PREDICTION_TIMEOUT_MS_KEY)).toMatchObject({
      type: "number",
      value: 30000,
    });
    // REPLACE-not-merge record: globalValue is what the section spreads writes onto.
    expect(snapshot.entries.find((e) => e.key === TASK_AGENT_CACHE_RETENTION_KEY)).toMatchObject({
      type: "record",
      value: { reviewer: "short" },
      globalValue: { reviewer: "short" },
    });
    // Whole-array replace: the Memory page's list section edits globalValue.
    expect(snapshot.entries.find((e) => e.key === HINDSIGHT_CONVERSATION_TAGS_KEY)).toMatchObject({
      type: "array",
      value: ["work"],
      globalValue: ["work"],
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "task.maxIdleAgents", value: 0 }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "browser.relayBrowser", value: "chromium" }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: COMPOSER_PREDICTION_TIMEOUT_MS_KEY, value: 60000 },
      writeRunner,
    );
    // The whole record/array rides every write; an edit is never a partial patch.
    await writeOmpSetting(
      { ompPath: OMP, key: TASK_AGENT_CACHE_RETENTION_KEY, value: { reviewer: "short", scout: "none" } },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: HINDSIGHT_CONVERSATION_TAGS_KEY, value: ["work", "personal"] },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "task.maxIdleAgents", "0", "--json"],
      ["config", "set", "browser.relayBrowser", "chromium", "--json"],
      ["config", "set", COMPOSER_PREDICTION_TIMEOUT_MS_KEY, "60000", "--json"],
      [
        "config",
        "set",
        TASK_AGENT_CACHE_RETENTION_KEY,
        JSON.stringify({ reviewer: "short", scout: "none" }),
        "--json",
      ],
      [
        "config",
        "set",
        HINDSIGHT_CONVERSATION_TAGS_KEY,
        JSON.stringify(["work", "personal"]),
        "--json",
      ],
    ]);

    // A binary below 19.4.10 publishes none of these keys: no rows, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "task.maxIdleAgents",
      "browser.relayBrowser",
      COMPOSER_PREDICTION_TIMEOUT_MS_KEY,
      TASK_AGENT_CACHE_RETENTION_KEY,
      HINDSIGHT_CONVERSATION_TAGS_KEY,
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads and writes the omp 19.4.11 step-summaries key (#1689) and skips it on older binaries", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [DISPLAY_STEP_SUMMARIES_KEY]: entry(true, "boolean", "Step Summaries"),
          },
          pristine: {
            [DISPLAY_STEP_SUMMARIES_KEY]: entry(false, "boolean", "Step Summaries"),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === DISPLAY_STEP_SUMMARIES_KEY)).toMatchObject({
      type: "boolean",
      value: true,
      globalValue: true,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: DISPLAY_STEP_SUMMARIES_KEY, value: true }, writeRunner);
    expect(writes).toEqual([["config", "set", DISPLAY_STEP_SUMMARIES_KEY, "true", "--json"]]);

    // A binary below 19.4.11 publishes no step-summaries key: no row, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === DISPLAY_STEP_SUMMARIES_KEY)).toBeUndefined();
  });

  it("reads and writes the omp 19.5.0 provider keys (#1719) and skips them on older binaries", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "providers.anthropic.dumpRefusals": entry(true, "boolean", "Dump Refusals"),
            "providers.webSearchProviderChoice": entry(true, "boolean", "Web Search Provider Choice"),
          },
          pristine: {
            "providers.anthropic.dumpRefusals": entry(false, "boolean", "Dump Refusals"),
            "providers.webSearchProviderChoice": entry(false, "boolean", "Web Search Provider Choice"),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "providers.anthropic.dumpRefusals")).toMatchObject({
      type: "boolean",
      value: true,
      globalValue: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "providers.webSearchProviderChoice")).toMatchObject({
      type: "boolean",
      value: true,
      globalValue: true,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.anthropic.dumpRefusals", value: true },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.webSearchProviderChoice", value: true },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "providers.anthropic.dumpRefusals", "true", "--json"],
      ["config", "set", "providers.webSearchProviderChoice", "true", "--json"],
    ]);

    // A binary below 19.5.0 publishes neither key: no rows, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === "providers.anthropic.dumpRefusals")).toBeUndefined();
    expect(older.entries.find((e) => e.key === "providers.webSearchProviderChoice")).toBeUndefined();
  });

  it("reads and writes mnemopi.denseMinCosine (#1729) and skips it on older binaries", async () => {
    const map = {
      "mnemopi.denseMinCosine": entry(0.55, "number", ""),
    };
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: map, pristine: map }, null),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "mnemopi.denseMinCosine")).toMatchObject({
      type: "number",
      value: 0.55,
      globalValue: 0.55,
      layer: "default",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: "mnemopi.denseMinCosine", value: 0.55 },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "mnemopi.denseMinCosine", "0.55", "--json"],
    ]);

    // An older binary publishes no denseMinCosine key: no row, nothing to write.
    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === "mnemopi.denseMinCosine")).toBeUndefined();
  });

  it("reads and writes wait.watchdog (#1753) and display.usage.* (#1749), skipping absent keys", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "wait.watchdog": entry(true, "boolean", "Interrupt stalled waits"),
            [DISPLAY_USAGE_ENABLED_KEY]: entry(true, "boolean", "Show usage lines"),
            [DISPLAY_USAGE_ITEMS_KEY]: entry(
              ["turn.time", "turn.tokens", "turn.cost", "request.cost"],
              "array",
              "Usage items",
            ),
          },
          pristine: {
            "wait.watchdog": entry(false, "boolean", "Interrupt stalled waits"),
            [DISPLAY_USAGE_ENABLED_KEY]: entry(true, "boolean", "Show usage lines"),
            [DISPLAY_USAGE_ITEMS_KEY]: entry(
              ["turn.time", "turn.tokens", "turn.cost"],
              "array",
              "Usage items",
            ),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "wait.watchdog")).toMatchObject({
      type: "boolean",
      value: true,
      globalValue: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === DISPLAY_USAGE_ENABLED_KEY)).toMatchObject({
      type: "boolean",
      value: true,
      layer: "default",
    });
    expect(snapshot.entries.find((e) => e.key === DISPLAY_USAGE_ITEMS_KEY)).toMatchObject({
      type: "array",
      value: ["turn.time", "turn.tokens", "turn.cost", "request.cost"],
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting({ ompPath: OMP, key: "wait.watchdog", value: true }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: DISPLAY_USAGE_ENABLED_KEY, value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: DISPLAY_USAGE_ITEMS_KEY, value: ["turn.time", "request.cost"] },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "wait.watchdog", "true", "--json"],
      ["config", "set", DISPLAY_USAGE_ENABLED_KEY, "false", "--json"],
      ["config", "set", DISPLAY_USAGE_ITEMS_KEY, '["turn.time","request.cost"]', "--json"],
    ]);

    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    expect(older.entries.find((e) => e.key === "wait.watchdog")).toBeUndefined();
    expect(older.entries.find((e) => e.key === DISPLAY_USAGE_ENABLED_KEY)).toBeUndefined();
    expect(older.entries.find((e) => e.key === DISPLAY_USAGE_ITEMS_KEY)).toBeUndefined();
  });

  it("reads and writes the omp 19.7.0 keys (#1765) and skips absent ones on older binaries", async () => {
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            [LIVE_INPUT_DEVICE_KEY]: entry(
              "mic-1",
              "string",
              "Microphone of live voice sessions on this machine, by device id; empty uses the system default",
            ),
            [LIVE_OUTPUT_DEVICE_KEY]: entry(
              "",
              "string",
              "Speaker of live voice sessions on this machine, by device id; empty uses the system default",
            ),
            [LIVE_ECHO_CANCELLATION_KEY]: entry(
              false,
              "boolean",
              "Remove the call's own voice from this machine's microphone, so speakers work without headphones",
            ),
            [LIVE_NOISE_SUPPRESSION_KEY]: entry(
              false,
              "boolean",
              "Suppress steady background noise in this machine's microphone during live calls",
            ),
            [LIVE_AUTO_GAIN_KEY]: entry(
              false,
              "boolean",
              "Level this machine's microphone volume automatically during live calls",
            ),
            "providers.geminiStreamToolArguments": entry(
              true,
              "boolean",
              "Stream Gemini 3+ tool-call arguments as they are generated (Vertex AI, Google AI Ultra). Long calls show progress instead of a silent stream, but fail as malformed far more often",
            ),
            "images.evictionStep": entry(
              0,
              "number",
              "When a conversation holds more images (or image bytes) than the provider accepts, drop the oldest ones in steps of this percent of the limit. Larger steps drop more at once but rewrite the cached prompt less often; 0 drops exactly what is over, which breaks the prompt cache on every new image past the limit.",
            ),
            "computer.agentCursor": entry(
              false,
              "boolean",
              "Show a separate animated cursor where the agent points, clicks and drags (never moves your pointer; hidden from screenshots). Applies to the next desktop session",
            ),
            "context.applyToolChangesImmediately": entry(
              true,
              "boolean",
              "Enabling, disabling or connecting tools and MCP servers reaches the model at once. Each change rewrites the cached prompt prefix, so the next request pays full input price (a prompt cache break). Off holds changes while the cache is warm and tells the model what changed; they apply at the next refresh, compaction, or /refresh. Models whose prompt cache does not expire apply changes immediately either way.",
            ),
          },
          pristine: {
            [LIVE_ECHO_CANCELLATION_KEY]: entry(true),
            [LIVE_NOISE_SUPPRESSION_KEY]: entry(true),
            [LIVE_AUTO_GAIN_KEY]: entry(true),
            "providers.geminiStreamToolArguments": entry(false),
            "images.evictionStep": entry(25, "number"),
            "computer.agentCursor": entry(true),
            "context.applyToolChangesImmediately": entry(false),
          },
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    const expectations = [
      [LIVE_INPUT_DEVICE_KEY, "string", "mic-1"],
      [LIVE_OUTPUT_DEVICE_KEY, "string", ""],
      [LIVE_ECHO_CANCELLATION_KEY, "boolean", false],
      [LIVE_NOISE_SUPPRESSION_KEY, "boolean", false],
      [LIVE_AUTO_GAIN_KEY, "boolean", false],
      ["providers.geminiStreamToolArguments", "boolean", true],
      ["images.evictionStep", "number", 0],
      ["computer.agentCursor", "boolean", false],
      ["context.applyToolChangesImmediately", "boolean", true],
    ] as const;
    for (const [key, type, value] of expectations) {
      expect(snapshot.entries.find((e) => e.key === key)).toMatchObject({
        type,
        value,
        layer: "global",
      });
    }

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: LIVE_INPUT_DEVICE_KEY, value: "mic-1" },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: LIVE_OUTPUT_DEVICE_KEY, value: "" },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: LIVE_ECHO_CANCELLATION_KEY, value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: LIVE_NOISE_SUPPRESSION_KEY, value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: LIVE_AUTO_GAIN_KEY, value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.geminiStreamToolArguments", value: true },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "images.evictionStep", value: 0 }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: "computer.agentCursor", value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "context.applyToolChangesImmediately", value: true },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "live.inputDevice", "mic-1", "--json"],
      ["config", "set", "live.outputDevice", "", "--json"],
      ["config", "set", "live.echoCancellation", "false", "--json"],
      ["config", "set", "live.noiseSuppression", "false", "--json"],
      ["config", "set", "live.autoGain", "false", "--json"],
      ["config", "set", "providers.geminiStreamToolArguments", "true", "--json"],
      ["config", "set", "images.evictionStep", "0", "--json"],
      ["config", "set", "computer.agentCursor", "false", "--json"],
      ["config", "set", "context.applyToolChangesImmediately", "true", "--json"],
    ]);

    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const [key] of expectations) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads, writes, and skips omp 19.7.1–19.8.3 keys (#1815, #1821, #1827, #1835, #1836)", async () => {
    const humanListing = [
      "  live.provider = stencil (auto|codex|stencil)",
      "  steeringTarget = aside (steer|aside)",
    ].join("\n");
    const snapshot = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner(
        {
          global: {
            "providers.antigravity-cli.conversationSweep": entry(false),
            "providers.deltaTunnel": entry(false),
            "live.provider": entry("stencil", "enum"),
            steeringTarget: entry("aside", "enum"),
            "tools.textToolCalls": entry(false),
            "tools.textToolCallModels": entry({ "ollama/deepseek-v4": true }, "record"),
            "edit.recoverInlineEdits": entry(false),
            "mcp.namespaceThreshold": entry(20, "number"),
            extendedContext: entry(true),
            "plan.enabled": entry(false),
            "spotlight.experiment.enabled": entry(true),
            "btw.inject": entry(true),
            "tools.artifactSpillThreshold": entry(100, "number"),
            "tools.artifactTailBytes": entry(40, "number"),
            "tools.artifactTailLines": entry(800, "number"),
          },
          pristine: {
            "providers.antigravity-cli.conversationSweep": entry(true),
            "providers.deltaTunnel": entry(true),
            "live.provider": entry("auto", "enum"),
            steeringTarget: entry("steer", "enum"),
            "tools.textToolCalls": entry(true),
            "tools.textToolCallModels": entry({}, "record"),
            "edit.recoverInlineEdits": entry(true),
            "mcp.namespaceThreshold": entry(12, "number"),
            extendedContext: entry(false),
            "plan.enabled": entry(true),
            "spotlight.experiment.enabled": entry(false),
            "btw.inject": entry(false),
            "tools.artifactSpillThreshold": entry(50, "number"),
            "tools.artifactTailBytes": entry(20, "number"),
            "tools.artifactTailLines": entry(500, "number"),
          },
          human: humanListing,
        },
        null,
      ),
    );
    expect(snapshot.error).toBeNull();
    expect(
      snapshot.entries.find((e) => e.key === "providers.antigravity-cli.conversationSweep"),
    ).toMatchObject({ type: "boolean", value: false, layer: "global" });
    expect(snapshot.entries.find((e) => e.key === "providers.deltaTunnel")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "live.provider")).toMatchObject({
      type: "enum",
      value: "stencil",
      options: ["auto", "codex", "stencil"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "steeringTarget")).toMatchObject({
      type: "enum",
      value: "aside",
      options: ["steer", "aside"],
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.textToolCalls")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.textToolCallModels")).toMatchObject({
      type: "record",
      value: { "ollama/deepseek-v4": true },
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "edit.recoverInlineEdits")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "mcp.namespaceThreshold")).toMatchObject({
      type: "number",
      value: 20,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "extendedContext")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "plan.enabled")).toMatchObject({
      type: "boolean",
      value: false,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "spotlight.experiment.enabled")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "btw.inject")).toMatchObject({
      type: "boolean",
      value: true,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.artifactSpillThreshold")).toMatchObject({
      type: "number",
      value: 100,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.artifactTailBytes")).toMatchObject({
      type: "number",
      value: 40,
      layer: "global",
    });
    expect(snapshot.entries.find((e) => e.key === "tools.artifactTailLines")).toMatchObject({
      type: "number",
      value: 800,
      layer: "global",
    });

    const writes: (readonly string[])[] = [];
    const writeRunner: OmpConfigRunner = async (args) => {
      writes.push(args);
      return "";
    };
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.antigravity-cli.conversationSweep", value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "providers.deltaTunnel", value: false },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "live.provider", value: "stencil" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "steeringTarget", value: "aside" }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "tools.textToolCalls", value: false }, writeRunner);
    await writeOmpSetting(
      {
        ompPath: OMP,
        key: "tools.textToolCallModels",
        value: { "ollama/deepseek-v4": true },
      },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "edit.recoverInlineEdits", value: false },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "mcp.namespaceThreshold", value: 20 },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "extendedContext", value: true }, writeRunner);
    await writeOmpSetting({ ompPath: OMP, key: "plan.enabled", value: false }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: "spotlight.experiment.enabled", value: true },
      writeRunner,
    );
    await writeOmpSetting({ ompPath: OMP, key: "btw.inject", value: true }, writeRunner);
    await writeOmpSetting(
      { ompPath: OMP, key: "tools.artifactSpillThreshold", value: 100 },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "tools.artifactTailBytes", value: 40 },
      writeRunner,
    );
    await writeOmpSetting(
      { ompPath: OMP, key: "tools.artifactTailLines", value: 800 },
      writeRunner,
    );
    expect(writes).toEqual([
      ["config", "set", "providers.antigravity-cli.conversationSweep", "false", "--json"],
      ["config", "set", "providers.deltaTunnel", "false", "--json"],
      ["config", "set", "live.provider", "stencil", "--json"],
      ["config", "set", "steeringTarget", "aside", "--json"],
      ["config", "set", "tools.textToolCalls", "false", "--json"],
      ["config", "set", "tools.textToolCallModels", '{"ollama/deepseek-v4":true}', "--json"],
      ["config", "set", "edit.recoverInlineEdits", "false", "--json"],
      ["config", "set", "mcp.namespaceThreshold", "20", "--json"],
      ["config", "set", "extendedContext", "true", "--json"],
      ["config", "set", "plan.enabled", "false", "--json"],
      ["config", "set", "spotlight.experiment.enabled", "true", "--json"],
      ["config", "set", "btw.inject", "true", "--json"],
      ["config", "set", "tools.artifactSpillThreshold", "100", "--json"],
      ["config", "set", "tools.artifactTailBytes", "40", "--json"],
      ["config", "set", "tools.artifactTailLines", "800", "--json"],
    ]);

    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      fakeRunner({ global: {}, pristine: {} }, null),
    );
    for (const key of [
      "providers.antigravity-cli.conversationSweep",
      "providers.deltaTunnel",
      "live.provider",
      "steeringTarget",
      "tools.textToolCalls",
      "tools.textToolCallModels",
      "edit.recoverInlineEdits",
      "mcp.namespaceThreshold",
      "extendedContext",
      "plan.enabled",
      "spotlight.experiment.enabled",
      "btw.inject",
      "tools.artifactSpillThreshold",
      "tools.artifactTailBytes",
      "tools.artifactTailLines",
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("reads, writes, and skips omp 19.8.4–19.8.6 keys (#1843, #1853)", async () => {
    const schema = {
      "paste.autoFileThreshold": {
        type: "number",
        value: 2000,
        description: "Auto-file large pastes threshold",
      },
      "live.idleStopMinutes": {
        type: "number",
        value: 10,
        description: "Idle auto-stop minutes",
      },
      "task.promptCacheFanout": {
        type: "boolean",
        value: false,
        description: "Share prompt cache write across fanout subagents",
      },
      "display.requestStatusDelaySeconds": {
        type: "number",
        value: 60,
        description: "Delay before showing stalled request status",
      },
    };
    const calls: (readonly string[])[] = [];
    const runner: OmpConfigRunner = async (args) => {
      calls.push(args);
      if (args[0] === "config" && args[1] === "list") return JSON.stringify(schema);
      if (args[0] === "config" && args[1] === "set") return "";
      throw new Error(`unexpected: ${args.join(" ")}`);
    };
    const snapshot = await readOmpSettings({ ompPath: "/bin/omp", projectCwd: null }, runner);
    expect(snapshot.error).toBeNull();
    expect(snapshot.entries.find((e) => e.key === "paste.autoFileThreshold")).toMatchObject({
      type: "number",
      value: 2000,
    });
    expect(snapshot.entries.find((e) => e.key === "live.idleStopMinutes")).toMatchObject({
      type: "number",
      value: 10,
    });
    expect(snapshot.entries.find((e) => e.key === "task.promptCacheFanout")).toMatchObject({
      type: "boolean",
      value: false,
    });
    expect(
      snapshot.entries.find((e) => e.key === "display.requestStatusDelaySeconds"),
    ).toMatchObject({
      type: "number",
      value: 60,
    });

    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "paste.autoFileThreshold", value: 0 },
      runner,
    );
    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "paste.autoFileThreshold", value: 500 },
      runner,
    );
    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "live.idleStopMinutes", value: 0 },
      runner,
    );
    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "live.idleStopMinutes", value: 15 },
      runner,
    );
    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "task.promptCacheFanout", value: true },
      runner,
    );
    await writeOmpSetting(
      { ompPath: "/bin/omp", key: "display.requestStatusDelaySeconds", value: 30 },
      runner,
    );
    expect(calls.filter((c) => c[1] === "set")).toEqual([
      ["config", "set", "paste.autoFileThreshold", "0", "--json"],
      ["config", "set", "paste.autoFileThreshold", "500", "--json"],
      ["config", "set", "live.idleStopMinutes", "0", "--json"],
      ["config", "set", "live.idleStopMinutes", "15", "--json"],
      ["config", "set", "task.promptCacheFanout", "true", "--json"],
      ["config", "set", "display.requestStatusDelaySeconds", "30", "--json"],
    ]);

    const older = await readOmpSettings(
      { ompPath: "/bin/omp", projectCwd: null },
      async () => JSON.stringify({}),
    );
    for (const key of [
      "paste.autoFileThreshold",
      "live.idleStopMinutes",
      "task.promptCacheFanout",
      "display.requestStatusDelaySeconds",
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });

  it("parity with the live omp binary — skipped when there is none", async () => {
    const ompPath = resolveOmpBinary();
    if (ompPath === null) return;
    const snapshot = await readOmpSettings({ ompPath, projectCwd: null });
    if (snapshot.error !== null) return;
    expect(snapshot.entries.find((e) => e.key === "auth.broker.extensions")?.value).toBe(false);
    // The generation marker is checked against omp's designed listing, not
    // the snapshot: readOmpSettings emits only allowlisted keys, and
    // providers.webSearchTimeoutSeconds is deliberately not one of them.
    const listed = JSON.parse(
      await execOmpConfigRunner(ompPath)(["config", "list", "--json"], {
        cwd: os.tmpdir(),
        env: process.env,
      }),
    ) as Record<string, unknown>;
    expect(
      listed["providers.webSearchTimeoutSeconds"],
      "omp no longer publishes providers.webSearchTimeoutSeconds",
    ).toBeDefined();
    // The first-share dialog's effective read (issue #679).
    for (const key of SHARE_SETTING_GROUP.keys) {
      expect(listed[key], `omp no longer publishes ${key}`).toBeDefined();
    }
    // The HUD compaction notch's per-model keys (issue #831).
    for (const key of COMPACTION_MODEL_THRESHOLD_SETTING_GROUP.keys) {
      expect(listed[key], `omp no longer publishes ${key}`).toBeDefined();
    }
    const discovered = await readWebSearchProviders({ ompPath });
    expect(discovered.providers.length, "omp published no web-search provider catalog").toBeGreaterThan(0);
    const version = await readInstalledOmpVersion(ompPath);
    if (version !== null && compareVersions(version, "19.4.0") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "task.maxRecursionDepth")).toMatchObject({
        type: "number",
      });
      expect(snapshot.entries.find((e) => e.key === "act.enabled")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["auto", "on", "off"]),
      });
      expect(snapshot.entries.find((e) => e.key === "tui.codeFrame")).toMatchObject({
        type: "boolean",
      });
    }
    if (version !== null && compareVersions(version, "19.4.1") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "hindsight.mentalModelMaxTokens")).toMatchObject({
        type: "number",
      });
      expect(snapshot.entries.find((e) => e.key === "ssh.multiplexing")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "gitlab.enabled")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "tier.devin")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["none", "priority"]),
      });
      expect(snapshot.entries.find((e) => e.key === SPEECH_CLOUD_SETTING_KEY)).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === AUTH_ENCRYPT_KEY)).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === TOOL_INTERCEPTOR_ENABLED_KEY)).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === TOOL_INTERCEPTOR_RULES_KEY)).toMatchObject({
        type: "array",
      });
    }
    if (version !== null && compareVersions(version, "19.4.3") >= 0) {
      // The #1576 batch: the scalars ride generic rows, and the dedicated
      // groups' keys stay published for their sections.
      expect(snapshot.entries.find((e) => e.key === "input.confirmClear")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["off", "double", "confirm"]),
      });
      expect(snapshot.entries.find((e) => e.key === "tools.approvalKeys")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["default", "strict"]),
      });
      expect(snapshot.entries.find((e) => e.key === "live.sleepPrevention")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["off", "idle", "display"]),
      });
      expect(snapshot.entries.find((e) => e.key === "thinkingProgressUpdates")).toMatchObject({
        type: "boolean",
      });
      expect(
        snapshot.entries.find((e) => e.key === "providers.anthropic.cacheKeepalive"),
      ).toMatchObject({ type: "boolean" });
      expect(snapshot.entries.find((e) => e.key === MCP_ALLOWED_SERVERS_KEY)).toMatchObject({
        type: "array",
      });
      expect(snapshot.entries.find((e) => e.key === TASK_MAX_EFFORT_BY_MODEL_KEY)).toMatchObject({
        type: "record",
      });
    }
    if (version !== null && compareVersions(version, "19.4.11") >= 0) {
      expect(snapshot.entries.find((e) => e.key === DISPLAY_STEP_SUMMARIES_KEY)).toMatchObject({
        type: "boolean",
      });
    }
    if (version !== null && compareVersions(version, "19.5.0") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "providers.anthropic.dumpRefusals")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "providers.webSearchProviderChoice")).toMatchObject({
        type: "boolean",
      });
    }
    if (version !== null && compareVersions(version, "19.5.1") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "mnemopi.denseMinCosine")).toMatchObject({
        type: "number",
      });
    }
    if (version !== null && compareVersions(version, "19.7.0") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "live.inputDevice")).toMatchObject({
        type: "string",
      });
      expect(snapshot.entries.find((e) => e.key === "live.outputDevice")).toMatchObject({
        type: "string",
      });
      expect(snapshot.entries.find((e) => e.key === "live.echoCancellation")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "live.noiseSuppression")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "live.autoGain")).toMatchObject({
        type: "boolean",
      });
      expect(
        snapshot.entries.find((e) => e.key === "providers.geminiStreamToolArguments"),
      ).toMatchObject({ type: "boolean" });
      expect(snapshot.entries.find((e) => e.key === "images.evictionStep")).toMatchObject({
        type: "number",
      });
      expect(snapshot.entries.find((e) => e.key === "computer.agentCursor")).toMatchObject({
        type: "boolean",
      });
      expect(
        snapshot.entries.find((e) => e.key === "context.applyToolChangesImmediately"),
      ).toMatchObject({ type: "boolean" });
    }
    if (version !== null && compareVersions(version, "19.8.2") >= 0) {
      expect(
        snapshot.entries.find((e) => e.key === "providers.antigravity-cli.conversationSweep"),
      ).toMatchObject({ type: "boolean" });
      expect(snapshot.entries.find((e) => e.key === "live.provider")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["auto", "codex", "stencil"]),
      });
      expect(snapshot.entries.find((e) => e.key === "steeringTarget")).toMatchObject({
        type: "enum",
        options: expect.arrayContaining(["steer", "aside"]),
      });
      expect(snapshot.entries.find((e) => e.key === "tools.textToolCalls")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "edit.recoverInlineEdits")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "mcp.namespaceThreshold")).toMatchObject({
        type: "number",
      });
    }
    if (version !== null && compareVersions(version, "19.8.3") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "providers.deltaTunnel")).toMatchObject({
        type: "boolean",
      });
    }
    if (version !== null && compareVersions(version, "19.8.4") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "paste.autoFileThreshold")).toMatchObject({
        type: "number",
      });
    }
    if (version !== null && compareVersions(version, "19.8.6") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "live.idleStopMinutes")).toMatchObject({
        type: "number",
      });
      expect(snapshot.entries.find((e) => e.key === "task.promptCacheFanout")).toMatchObject({
        type: "boolean",
      });
      expect(
        snapshot.entries.find((e) => e.key === "display.requestStatusDelaySeconds"),
      ).toMatchObject({
        type: "number",
      });
    }
    if (version !== null && compareVersions(version, "19.8.12") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "tools.textToolCallModels")).toMatchObject({
        type: "record",
      });
      expect(snapshot.entries.find((e) => e.key === "tools.textToolCalls")).toMatchObject({
        type: "boolean",
        value: false,
      });
      expect(snapshot.entries.find((e) => e.key === "auth.broker.extensions")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === "auth.gateway.extensions")).toMatchObject({
        type: "boolean",
      });
    }
    if (version !== null && compareVersions(version, "19.8.13") >= 0) {
      expect(snapshot.entries.find((e) => e.key === "spotlight.experiment.find")).toMatchObject({
        type: "boolean",
      });
      expect(snapshot.entries.find((e) => e.key === TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY)).toMatchObject({
        type: "record",
      });
      // Pristine defaults under an isolated HOME so developer config cannot
      // change the expected value.
      const pristineHome = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-pristine-"));
      let pristine: Record<string, { value?: unknown }>;
      try {
        pristine = JSON.parse(
          await execOmpConfigRunner(ompPath)(["config", "list", "--json"], {
            cwd: os.tmpdir(),
            env: pristineEnvironment(pristineHome),
          }),
        ) as Record<string, { value?: unknown }>;
      } finally {
        fs.rmSync(pristineHome, { recursive: true, force: true });
      }
      expect(pristine["auth.broker.extensions"]?.value).toBe(false);
      expect(pristine["auth.gateway.extensions"]?.value).toBe(false);
      expect(pristine["spotlight.experiment.find"]?.value).toBe(true);
      expect(pristine[TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY]?.value).toEqual({});
    }
  }, 30_000);

  it("omits the 19.8.12–19.8.13 keys on older binaries and writes boolean rows", async () => {
    const schema = {
      "auth.broker.extensions": { type: "boolean", value: false, description: "" },
      "auth.gateway.extensions": { type: "boolean", value: false, description: "" },
      "spotlight.experiment.find": { type: "boolean", value: true, description: "" },
      [TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY]: { type: "record", value: {}, description: "" },
    };
    const calls: (readonly string[])[] = [];
    const runner: OmpConfigRunner = async (args) => {
      calls.push(args);
      if (args[0] === "config" && args[1] === "list") return JSON.stringify(schema);
      if (args[0] === "config" && args[1] === "set") return "";
      throw new Error(`unexpected: ${args.join(" ")}`);
    };
    const snapshot = await readOmpSettings({ ompPath: OMP, projectCwd: null }, runner);
    for (const key of [
      "auth.broker.extensions",
      "auth.gateway.extensions",
      "spotlight.experiment.find",
      TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
    ]) {
      expect(snapshot.entries.find((e) => e.key === key)).toBeDefined();
    }
    await writeOmpSetting({ ompPath: OMP, key: "auth.broker.extensions", value: true }, runner);
    await writeOmpSetting({ ompPath: OMP, key: "auth.gateway.extensions", value: true }, runner);
    await writeOmpSetting({ ompPath: OMP, key: "spotlight.experiment.find", value: false }, runner);
    expect(calls).toContainEqual(["config", "set", "auth.broker.extensions", "true", "--json"]);
    expect(calls).toContainEqual(["config", "set", "auth.gateway.extensions", "true", "--json"]);
    expect(calls).toContainEqual(["config", "set", "spotlight.experiment.find", "false", "--json"]);

    const older = await readOmpSettings(
      { ompPath: OMP, projectCwd: null },
      async () => JSON.stringify({}),
    );
    for (const key of [
      "auth.broker.extensions",
      "auth.gateway.extensions",
      "spotlight.experiment.find",
      TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
    ]) {
      expect(older.entries.find((e) => e.key === key)).toBeUndefined();
    }
  });
});

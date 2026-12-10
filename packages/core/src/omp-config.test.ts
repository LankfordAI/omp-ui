import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatModelRole,
  getOmpAgentDir,
  parseModelRole,
  readLayeredConfigLists,
  readEffectiveDisabledExtensions,
  readOmpAdvisorDefaults,
  readOmpModelRole,
} from "./omp-config";

const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-cfg-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("parseModelRole", () => {
  it("splits omp's :level thinking suffix off the model id", () => {
    expect(parseModelRole("openrouter/anthropic/claude-opus-5:high")).toEqual({
      model: "openrouter/anthropic/claude-opus-5",
      level: "high",
    });
  });

  it("keeps a bare selector whole", () => {
    expect(parseModelRole("openrouter/openai/gpt-5.6-luna")).toEqual({
      model: "openrouter/openai/gpt-5.6-luna",
    });
  });

  it("leaves a non-level colon suffix on the model id", () => {
    // OpenRouter ships ids like `model:exacto`; splitting it would resolve to a
    // different model, so only a bare alphabetic tail counts as a level.
    expect(parseModelRole("openrouter/openai/gpt-5:exacto-2")).toEqual({
      model: "openrouter/openai/gpt-5:exacto-2",
    });
  });

  it("treats an empty selector as unset", () => {
    expect(parseModelRole("   ")).toBeNull();
  });

  it("round-trips through formatModelRole", () => {
    for (const value of ["a/b:high", "a/b", "x/y:exacto-2"]) {
      expect(formatModelRole(parseModelRole(value)!)).toBe(value);
    }
  });
});

describe("getOmpAgentDir", () => {
  it("resolves the default profile's agent dir under $HOME", () => {
    expect(getOmpAgentDir({})).toBe(path.join(os.homedir(), ".omp", "agent"));
  });

  it("nests named profiles, ignoring PI_CODING_AGENT_DIR", () => {
    // Matches omp: the explicit agent-dir override applies to the DEFAULT
    // profile only, so a profile must not silently inherit it.
    expect(getOmpAgentDir({ OMP_PROFILE: "work", PI_CODING_AGENT_DIR: "/elsewhere" })).toBe(
      path.join(os.homedir(), ".omp", "profiles", "work", "agent"),
    );
  });

  it("honours PI_CODING_AGENT_DIR for the default profile", () => {
    expect(getOmpAgentDir({ PI_CODING_AGENT_DIR: "/custom/agent" })).toBe(path.resolve("/custom/agent"));
  });
});

describe("readOmpAdvisorDefaults", () => {
  /** Lays out an agent dir the way omp does, and returns the env pointing at it. */
  function agentDir(config: string | null): NodeJS.ProcessEnv {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    if (config !== null) fs.writeFileSync(path.join(agent, "config.yml"), config);
    return { PI_CODING_AGENT_DIR: agent };
  }

  it("reads advisor.enabled and modelRoles.advisor from the global config", () => {
    const env = agentDir(
      [
        "modelRoles: ",
        "  advisor: openrouter/anthropic/claude-opus-5:high",
        "  default: openrouter/anthropic/claude-opus-5:high",
        "symbolPreset: unicode",
        "advisor: ",
        "  enabled: true",
        "",
      ].join("\n"),
    );
    expect(readOmpAdvisorDefaults(tmpDir(), env)).toEqual({
      enabled: true,
      role: { model: "openrouter/anthropic/claude-opus-5", level: "high" },
    });
  });

  it("matches omp's own defaults when nothing is configured", () => {
    expect(readOmpAdvisorDefaults(tmpDir(), agentDir(null))).toEqual({
      enabled: false,
      role: null,
    });
  });

  it("lets the project config override the global advisor role", () => {
    const env = agentDir("modelRoles:\n  advisor: global/model\nadvisor:\n  enabled: true\n");
    const project = tmpDir();
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(project, ".omp", "config.yml"),
      "modelRoles:\n  advisor: project/model\n",
    );
    expect(readOmpAdvisorDefaults(project, env)).toEqual({
      // Project wins on the role but says nothing about `enabled`, which must
      // therefore survive from the global layer rather than reset to false.
      enabled: true,
      role: { model: "project/model" },
    });
  });

  it("ignores a same-named key nested under a different parent", () => {
    // `tier.advisor` is a real omp setting; reading it as the model role would
    // pin the advisor to a service-tier string.
    const env = agentDir("tier:\n  advisor: priority\nmodelRoles:\n  default: a/b\n");
    expect(readOmpAdvisorDefaults(tmpDir(), env).role).toBeNull();
  });

  it("strips comments and quotes from a scalar", () => {
    const env = agentDir('modelRoles:\n  advisor: "a/b:high"   # the reviewer\n');
    expect(readOmpAdvisorDefaults(tmpDir(), env).role).toEqual({ model: "a/b", level: "high" });
  });

  it("degrades to unset rather than throwing on an unreadable config", () => {
    // A directory where config.yml belongs: readFileSync throws EISDIR.
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(path.join(agent, "config.yml"), { recursive: true });
    expect(readOmpAdvisorDefaults(tmpDir(), { PI_CODING_AGENT_DIR: agent })).toEqual({
      enabled: false,
      role: null,
    });
  });
});

describe("readOmpModelRole", () => {
  function agentDir(config: string | null): NodeJS.ProcessEnv {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    if (config !== null) fs.writeFileSync(path.join(agent, "config.yml"), config);
    return { PI_CODING_AGENT_DIR: agent };
  }

  it("takes the first role the config actually binds", () => {
    // `tiny` is unset, so the chain must fall through to `smol` rather than
    // stopping at the first name it was asked about.
    const env = agentDir("modelRoles:\n  smol: a/smol\n  default: a/default\n");
    expect(readOmpModelRole(tmpDir(), ["tiny", "commit", "smol"], env)).toEqual({
      model: "a/smol",
    });
  });

  it("prefers an earlier role over a later one", () => {
    const env = agentDir("modelRoles:\n  tiny: a/tiny:medium\n  smol: a/smol\n");
    expect(readOmpModelRole(tmpDir(), ["tiny", "commit", "smol"], env)).toEqual({
      model: "a/tiny",
      level: "medium",
    });
  });

  it("lets the project config override the global binding for the same role", () => {
    const env = agentDir("modelRoles:\n  tiny: global/tiny\n");
    const project = tmpDir();
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(project, ".omp", "config.yml"),
      "modelRoles:\n  tiny: project/tiny\n",
    );
    expect(readOmpModelRole(project, ["tiny", "smol"], env)).toEqual({ model: "project/tiny" });
  });

  it("returns null when the config binds none of the roles", () => {
    const env = agentDir("modelRoles:\n  default: a/default\n");
    expect(readOmpModelRole(tmpDir(), ["tiny", "commit", "smol"], env)).toBeNull();
  });
});

describe("readLayeredConfigLists", () => {
  /** Lays out an agent dir the way omp does, and returns the env pointing at it. */
  function agentDir(config: string | null): NodeJS.ProcessEnv {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    if (config !== null) fs.writeFileSync(path.join(agent, "config.yml"), config);
    return { PI_CODING_AGENT_DIR: agent };
  }

  function projectLayer(project: string, config: string | null): string {
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    if (config !== null) fs.writeFileSync(path.join(project, ".omp", "config.yml"), config);
    return project;
  }

  it("answers undefined for a key no layer names", () => {
    const env = agentDir("other:\n  key: [a]\n");
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(false);
    expect(read.layers).toEqual([{ value: undefined }]);
  });

  it("answers no layers when no config file exists at all", () => {
    const env = agentDir(null);
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(false);
    expect(read.layers).toEqual([]);
  });

  it("reads a flow-style list from the global layer", () => {
    const env = agentDir("skills:\n  ignoredSkills: [\"a\", \"b glob\"]\n");
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(false);
    expect(read.layers).toEqual([{ value: ["a", "b glob"] }]);
  });

  it("reads a block-style list and merges across layers, later winning per name", () => {
    const env = agentDir("skills:\n  ignoredSkills:\n    - alpha\n    - beta\n");
    const project = projectLayer(
      tmpDir(),
      "skills:\n  ignoredSkills:\n    - gamma\n",
    );
    const read = readLayeredConfigLists(project, "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(false);
    expect(read.layers).toEqual([
      { value: ["alpha", "beta"] },
      { value: ["gamma"] },
    ]);
  });

  it("reads an empty flow list as an empty array", () => {
    const env = agentDir("skills:\n  ignoredSkills: []\n");
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.layers).toEqual([{ value: [] }]);
  });

  it("reports a non-list scalar at the key as an unreadable layer", () => {
    const env = agentDir("skills:\n  ignoredSkills: just-a-string\n");
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(true);
    expect(read.layers).toEqual([{ value: null }]);
  });

  it("reports an empty project-layer text as unreadable only when the key exists", () => {
    // A config file that exists but does not parse as a list at the key is
    // the fail-closed case; an absent file contributes nothing at all.
    const env = agentDir(null);
    const project = projectLayer(tmpDir(), "skills:\n  ignoredSkills: {broken\n");
    const read = readLayeredConfigLists(project, "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(true);
    expect(read.layers).toEqual([{ value: null }]);
  });

  it("distinguishes a per-layer mix of absent, list, and error", () => {
    const env = agentDir("skills:\n  ignoredSkills:\n    - keep\n");
    const project = projectLayer(tmpDir(), "skills:\n  ignoredSkills: [not-a-list\n");
    const read = readLayeredConfigLists(project, "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(true);
    expect(read.layers).toEqual([
      { value: ["keep"] },
      { value: null },
    ]);
  });
});

describe("readLayeredConfigLists flow-list quoting", () => {
  function agentDir(config: string | null): NodeJS.ProcessEnv {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    if (config !== null) fs.writeFileSync(path.join(agent, "config.yml"), config);
    return { PI_CODING_AGENT_DIR: agent };
  }

  it("keeps a quoted skill name containing a comma whole", () => {
    const env = agentDir('skills:\n  ignoredSkills: ["a, b", "c"]\n');
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.anyError).toBe(false);
    expect(read.layers).toEqual([{ value: ["a, b", "c"] }]);
  });

  it("keeps a single-quoted comma name whole too", () => {
    const env = agentDir("skills:\n  ignoredSkills: ['x, y', z]\n");
    const read = readLayeredConfigLists(tmpDir(), "skills", "ignoredSkills", env);
    expect(read.layers).toEqual([{ value: ["x, y", "z"] }]);
  });
});

describe("readEffectiveDisabledExtensions", () => {
  /** Agent dir + optional project dir with the given config texts. */
  function layout(opts: {
    global?: string | null;
    project?: string | null;
  }): { env: NodeJS.ProcessEnv; projectDir: string } {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    const projectDir = path.join(root, "project");
    fs.mkdirSync(path.join(projectDir, ".omp"), { recursive: true });
    if (opts.global !== undefined && opts.global !== null) {
      fs.writeFileSync(path.join(agent, "config.yml"), opts.global);
    }
    if (opts.project !== undefined && opts.project !== null) {
      fs.writeFileSync(path.join(projectDir, ".omp", "config.yml"), opts.project);
    }
    return { env: { PI_CODING_AGENT_DIR: agent }, projectDir };
  }

  it("returns an empty disabled list when no layer sets the key", () => {
    const { env, projectDir } = layout({});
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.11", env)).toEqual({
      ok: true,
      disabled: [],
      disabledUnion: [],
      enabled: [],
    });
  });

  it("unions global and project layers on 19.4.11 instead of replacing (issue #1688)", () => {
    const { env, projectDir } = layout({
      global: "disabledExtensions:\n  - mcp:alpha\n",
      project: "disabledExtensions:\n  - mcp:beta\n",
    });
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.11", env)).toEqual({
      ok: true,
      disabled: ["mcp:alpha", "mcp:beta"],
      disabledUnion: ["mcp:alpha", "mcp:beta"],
      enabled: [],
    });
  });

  it("keeps replace semantics for older binaries and ignores enabledExtensions there", () => {
    const { env, projectDir } = layout({
      global: "disabledExtensions:\n  - mcp:alpha\n",
      project: "disabledExtensions:\n  - mcp:beta\nenabledExtensions:\n  - mcp:alpha\n",
    });
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.10", env)).toEqual({
      ok: true,
      disabled: ["mcp:beta"],
      disabledUnion: ["mcp:beta"],
      enabled: [],
    });
    // An unknown binary version reads as pre-union too.
    expect(readEffectiveDisabledExtensions(projectDir, null, env).ok &&
      (readEffectiveDisabledExtensions(projectDir, null, env) as { disabled: string[] }).disabled).toEqual([
      "mcp:beta",
    ]);
  });

  it("subtracts enabledExtensions across layers on 19.4.11", () => {
    const { env, projectDir } = layout({
      global: "disabledExtensions:\n  - mcp:alpha\n  - mcp:beta\n",
      project: "enabledExtensions:\n  - mcp:alpha\n",
    });
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.11", env)).toEqual({
      ok: true,
      disabled: ["mcp:beta"],
      disabledUnion: ["mcp:alpha", "mcp:beta"],
      enabled: ["mcp:alpha"],
    });
  });

  it("lets an empty project list clear the global layer but not re-enable", () => {
    const { env, projectDir } = layout({
      global: "disabledExtensions:\n  - mcp:alpha\n",
      project: "disabledExtensions: []\n",
    });
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.11", env)).toEqual({
      ok: true,
      disabled: [],
      disabledUnion: [],
      enabled: [],
    });
  });

  it("prefers config.yml over config.yaml within a layer", () => {
    const root = tmpDir();
    const agent = path.join(root, "agent");
    fs.mkdirSync(agent, { recursive: true });
    fs.writeFileSync(path.join(agent, "config.yaml"), "disabledExtensions:\n  - mcp:from-yaml\n");
    fs.writeFileSync(path.join(agent, "config.yml"), "disabledExtensions:\n  - mcp:from-yml\n");
    const res = readEffectiveDisabledExtensions(null, "19.4.11", { PI_CODING_AGENT_DIR: agent });
    expect(res.ok && (res as { disabled: string[] }).disabled).toEqual(["mcp:from-yml"]);
  });

  it("treats empty or comment-only YAML as an empty mapping without error", () => {
    const { env } = layout({ global: "# just a comment\n" });
    const res = readEffectiveDisabledExtensions(null, "19.4.11", env);
    expect(res).toEqual({ ok: true, disabled: [], disabledUnion: [], enabled: [] });
  });

  it("returns ok:false on YAML parse error, non-mapping root, or non-string-array value", () => {
    const cases = ["disabledExtensions: [unclosed\n", "- just-a-list\n", "disabledExtensions:\n  - mcp:ok\n  - 42\n"];
    for (const text of cases) {
      const { env } = layout({ global: text });
      expect(readEffectiveDisabledExtensions(null, "19.4.11", env).ok).toBe(false);
    }
  });

  it("fails on a malformed enabledExtensions only under union semantics", () => {
    const { env, projectDir } = layout({ project: "enabledExtensions: not-an-array\n" });
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.11", env).ok).toBe(false);
    // Pre-19.4.11 binaries ignore a key they never registered, so the read stands.
    expect(readEffectiveDisabledExtensions(projectDir, "19.4.10", env).ok).toBe(true);
  });
});

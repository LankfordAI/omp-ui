import nodeFs, * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertAgentLaunch, buildAgentLaunch, supportsIsolatedAgentStorage,
  type AgentLaunch, type AgentModelBinding, type AgentScope,
} from "./launch";

const binding: AgentModelBinding = {
  model: "inert", baseUrl: "http://127.0.0.1:31337/v1", capability: "ab".repeat(32), maxTokens: 128,
};
const scope: AgentScope = {
  registryDir: "", agentId: "da572ed2-9b5b-476c-ab25-fdb643a6b728",
  threadId: "d008c376-7ffd-4882-bf46-c23608f62783", epoch: 1,
};
const unsupported = !supportsIsolatedAgentStorage();
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "agent-launch-"));
  scope.registryDir = path.join(root, "registry");
  fs.mkdirSync(scope.registryDir, { mode: 0o700 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function agentRoot(): string {
  return path.join(scope.registryDir, "agents", scope.agentId);
}

function models(launch: AgentLaunch): string {
  return path.join(launch.env.HOME!, ".omp", "agent", "models.yml");
}

it.runIf(unsupported)("refuses to approximate owner-only permissions on unsupported platforms", () => {
  expect(() => buildAgentLaunch(scope, binding)).toThrow(/permissions/);
  expect(fs.readdirSync(scope.registryDir)).toEqual([]);
});

describe.skipIf(unsupported)("isolated agent launch", () => {
  it("builds only private roots, locale, fixed executables and retention pins from a hostile environment", () => {
    const ambient = path.join(root, "ambient");
    const agentDir = path.join(ambient, ".omp", "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "models.yml"), "providers: {ambient: {apiKey: secret}}\n");
    fs.writeFileSync(path.join(agentDir, "config.yml"), "memory: {backend: hindsight}\n");
    for (const key of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "TMPDIR",
      "APPDATA", "LOCALAPPDATA", "OMP_PROFILE", "PI_CODING_AGENT_DIR", "OMP_CONFIG_DIR", "PI_CONFIG_FILES",
      "SSH_AUTH_SOCK", "HTTP_PROXY", "HTTPS_PROXY", "NODE_OPTIONS", "PATH", "LANG", "OPENAI_API_KEY",
      "AWS_ACCESS_KEY_ID", "BASH_ENV", "GITHUB_TOKEN", "HINDSIGHT_AUTO_RETAIN", "UNRELATED_MARKER"]) {
      vi.stubEnv(key, ambient);
    }
    const launch = buildAgentLaunch(scope, binding);
    const { env, runDir } = launch;
    expect(Object.keys(env).sort()).toEqual([
      "HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
      "XDG_RUNTIME_DIR", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TMP", "TEMP", "PATH", "LANG",
      "HINDSIGHT_AUTO_RETAIN", "HINDSIGHT_AUTO_RECALL",
    ].sort());
    expect(env).toMatchObject({
      PATH: "/usr/bin:/bin", LANG: "C.UTF-8", USERPROFILE: env.HOME, TMP: env.TMPDIR, TEMP: env.TMPDIR,
      HINDSIGHT_AUTO_RETAIN: "false", HINDSIGHT_AUTO_RECALL: "false",
    });
    expect(Object.values(env)).not.toContain(ambient);
    expect(Object.values(env)).not.toContain(binding.capability);
    expect(process.env.HINDSIGHT_AUTO_RETAIN).toBe(ambient);
    for (const dir of [env.HOME, env.TMPDIR, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME,
      env.XDG_STATE_HOME, env.XDG_RUNTIME_DIR, env.APPDATA, env.LOCALAPPDATA, launch.cwd]) {
      expect(path.dirname(dir!)).toBe(runDir);
    }
    expect(launch.model).toBe("isolated/inert");
    expect(JSON.parse(fs.readFileSync(models(launch), "utf8"))).toEqual({
      providers: {
        isolated: {
          baseUrl: binding.baseUrl, api: "openai-completions", apiKey: binding.capability,
          models: [{ id: "inert", name: "inert", reasoning: false, contextWindow: 131072, maxTokens: 128 }],
        },
      },
    });
    expect(JSON.parse(fs.readFileSync(launch.configOverlays[0], "utf8"))).toMatchObject({
      memory: { backend: "off" }, mnemopi: { autoRecall: false, autoRetain: false },
      hindsight: { autoRecall: false, autoRetain: false }, autolearn: { enabled: false },
      retry: { enabled: false, modelFallback: false }, startup: { checkUpdate: false },
      update: { auto: false }, models: { offline: true }, mcp: { enableProjectConfig: false, shared: false },
    });
    const agents = path.join(scope.registryDir, "agents");
    for (const file of ["", ...fs.readdirSync(agents, { recursive: true, encoding: "utf8" })]) {
      const stat = fs.lstatSync(path.join(agents, file));
      expect(stat.uid).toBe(process.getuid!());
      expect(stat.mode & 0o7777).toBe(stat.isDirectory() ? 0o700 : 0o600);
    }
    assertAgentLaunch(launch);
  });

  it("keeps knowledge and past lineages out of subsequent runs, including the same thread and epoch", () => {
    const first = buildAgentLaunch(scope, binding);
    assertAgentLaunch(first);
    const workspace = path.join(agentRoot(), "workspace");
    for (const dir of [workspace, first.cwd, first.env.HOME!, first.lineageDir]) {
      fs.writeFileSync(path.join(dir, ".env"), "OLD_MARKER=1");
    }
    const second = buildAgentLaunch(scope, { ...binding, capability: "cd".repeat(32) });
    const third = buildAgentLaunch({ ...scope, epoch: 2 }, binding);
    expect(path.dirname(second.runDir)).toBe(path.join(agentRoot(), "runs"));
    expect(path.dirname(second.lineageDir)).toBe(path.join(agentRoot(), "contexts", scope.threadId, "1"));
    expect(path.dirname(third.lineageDir)).not.toBe(path.dirname(second.lineageDir));
    expect(second.runDir).not.toBe(first.runDir);
    expect(second.lineageDir).not.toBe(first.lineageDir);
    expect(fs.readdirSync(second.cwd)).toEqual([]);
    expect(fs.readdirSync(second.lineageDir)).toEqual([]);
    expect(fs.readdirSync(second.env.HOME!)).toEqual([".omp"]);
    expect(fs.readFileSync(models(second), "utf8")).not.toContain(binding.capability);
    expect(fs.readdirSync(workspace)).toEqual([".env"]);
    assertAgentLaunch(second);
    assertAgentLaunch(third);
  });

  it("binds immutable launch parameters to one successful redemption, not a copied shape", () => {
    const input = { ...binding };
    const launch = buildAgentLaunch(scope, input);
    input.model = "other";
    expect(launch.binding!.model).toBe("inert");
    expect(Reflect.set(launch, "lineageDir", root)).toBe(false);
    expect(Reflect.set(launch.env, "OPENAI_API_KEY", "injected")).toBe(false);
    expect(Reflect.set(launch.binding!, "baseUrl", "https://invalid.test")).toBe(false);
    expect(Reflect.set(launch.configOverlays, 0, root)).toBe(false);
    expect(() => assertAgentLaunch({ ...launch })).toThrow(/Unissued/);
    expect(() => assertAgentLaunch(new Proxy(launch, {}))).toThrow(/Unissued/);
    assertAgentLaunch(launch);
    expect(() => assertAgentLaunch(launch)).toThrow(/consumed/);
  });

  it.each(["models", "config"])("compares exact %s bytes and consumes even a failed redemption", (file) => {
    const launch = buildAgentLaunch(scope, binding);
    const target = file === "models" ? models(launch) : launch.configOverlays[0];
    const bytes = fs.readFileSync(target);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    fs.writeFileSync(target, changed);
    expect(() => assertAgentLaunch(launch)).toThrow(/changed/);
    fs.writeFileSync(target, bytes);
    expect(() => assertAgentLaunch(launch)).toThrow(/consumed/);
  });

  const substitutions: [string, (launch: AgentLaunch) => void][] = [
    ["writable model", l => fs.chmodSync(models(l), 0o620)],
    ["hard-linked config", l => fs.linkSync(l.configOverlays[0], path.join(root, "link"))],
    ["model symlink", l => {
      const moved = path.join(root, "moved");
      fs.renameSync(models(l), moved);
      fs.symlinkSync(moved, models(l));
    }],
    ["identical replacement config", l => {
      const moved = path.join(root, "moved");
      fs.renameSync(l.configOverlays[0], moved);
      fs.copyFileSync(moved, l.configOverlays[0]);
    }],
    ["permissive workspace", () => fs.chmodSync(path.join(agentRoot(), "workspace"), 0o755)],
    ["permissive registry", () => fs.chmodSync(scope.registryDir, 0o777)],
    ["missing temp", l => fs.rmdirSync(l.env.TMPDIR!)],
    ["redirected home", l => {
      const moved = path.join(root, "moved");
      fs.renameSync(l.env.HOME!, moved);
      fs.symlinkSync(moved, l.env.HOME!);
    }],
    ["replaced cwd", l => {
      fs.renameSync(l.cwd, path.join(root, "old-cwd"));
      fs.mkdirSync(l.cwd, { mode: 0o700 });
    }],
    ["project discovery", l => fs.writeFileSync(path.join(l.cwd, ".mcp.json"), "{}")],
    ["dotenv", l => fs.writeFileSync(path.join(l.env.HOME!, ".env"), "UNRELATED=1")],
    ["extension", l => fs.mkdirSync(path.join(path.dirname(models(l)), "extensions"))],
    ["foreign lineage", l => fs.writeFileSync(path.join(l.lineageDir, "other.jsonl"), "{}")],
  ];
  it.each(substitutions)("rejects pre-spawn tampering: %s", (_, tamper) => {
    const launch = buildAgentLaunch(scope, binding);
    tamper(launch);
    expect(() => assertAgentLaunch(launch)).toThrow();
  });

  it("does not follow symlinks above or inside the registry, or repair permissive roots", () => {
    const alias = path.join(root, "alias");
    fs.symlinkSync(root, alias);
    expect(() => buildAgentLaunch({ ...scope, registryDir: path.join(alias, "registry") }, binding)).toThrow();
    expect(fs.readdirSync(scope.registryDir)).toEqual([]);
    const agents = path.join(scope.registryDir, "agents");
    fs.mkdirSync(agents, { mode: 0o700 });
    fs.chmodSync(agents, 0o755);
    expect(() => buildAgentLaunch(scope, binding)).toThrow(/private/);
    expect(fs.lstatSync(agents).mode & 0o777).toBe(0o755);
    fs.chmodSync(agents, 0o700);
    const victim = fs.mkdtempSync(path.join(root, "victim-"));
    fs.symlinkSync(victim, agentRoot());
    expect(() => buildAgentLaunch(scope, binding)).toThrow(/private/);
    expect(fs.readdirSync(victim)).toEqual([]);
  });

  it.each(["write error", "silent short write"])("fails closed on %s without falling back to global settings", (kind) => {
    const spy = vi.spyOn(nodeFs, "writeFileSync").mockImplementationOnce(() => {
      if (kind === "write error") throw new Error("forced write failure");
    });
    syncBuiltinESMExports();
    try {
      expect(() => buildAgentLaunch(scope, binding)).toThrow(kind === "write error" ? /forced write failure/ : /configuration changed/);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("rejects unsafe scope and binding values before allocating any private storage", () => {
    for (const invalid of [
      { registryDir: "." }, { registryDir: `${root}/../registry` }, { agentId: "../outside" },
      { threadId: "" }, { threadId: `${scope.threadId}/../x` }, { epoch: -1 }, { epoch: 0.1 },
      { epoch: Number.MAX_SAFE_INTEGER + 1 },
    ]) expect(() => buildAgentLaunch({ ...scope, ...invalid }, binding)).toThrow(/scope/);
    for (const invalid of [
      { model: "" }, { model: "--model" }, { model: "other/model" }, { model: "inert:high" },
      { model: "inert\nkey: value" }, { model: "a".repeat(129) }, { capability: "" },
      { capability: "g".repeat(64) }, { maxTokens: 0 }, { maxTokens: NaN }, { maxTokens: 131073 },
      { maxTokens: 1.5 }, ...["localhost:80/v1", "127.0.0.1:0/v1", "127.0.0.1:65536/v1",
        "127.0.0.1:81/v1?key=1", "127.0.0.1:81@other/v1", "127.0.0.1:81/path/../v1", "127.0.0.2:81/v1",
      ].map(host => ({ baseUrl: `http://${host}` })),
    ]) expect(() => buildAgentLaunch(scope, { ...binding, ...invalid })).toThrow(/binding/);
    expect(fs.readdirSync(scope.registryDir)).toEqual([]);
  });

  it("builds an omp-transport launch with private overlay, TMPDIR, thinking level, and single-use redemption", () => {
    const launch = buildAgentLaunch(scope, {
      kind: "omp",
      provider: "openrouter",
      model: "google/gemini-4-neon",
      thinkingLevel: "high",
      maxTokens: 4096,
      ompPath: "/usr/local/bin/omp",
      hostEnv: { HOME: "/home/tester", PATH: "/usr/bin", OMP_UI_AGENT_MODELS: "secret", OPENAI_API_KEY: "ambient-key" },
      providerEnv: { OPENROUTER_API_KEY: "injected-key" },
    });
    expect(launch.transport).toBe("omp");
    expect(launch.binding).toBeUndefined();
    expect(launch.model).toBe("openrouter/google/gemini-4-neon");
    expect(launch.thinking).toBe("high");
    expect(launch.expectedModel).toEqual({ provider: "openrouter", id: "google/gemini-4-neon" });
    expect(launch.env.HOME).toBe("/home/tester");
    expect(launch.env.OPENROUTER_API_KEY).toBe("injected-key");
    expect(launch.env.OPENAI_API_KEY).toBeUndefined();
    expect(launch.env.OMP_UI_AGENT_MODELS).toBeUndefined();
    expect(launch.env.HINDSIGHT_AUTO_RETAIN).toBe("false");
    expect(launch.env.HINDSIGHT_AUTO_RECALL).toBe("false");
    expect(path.dirname(launch.env.TMPDIR!)).toBe(launch.runDir);
    expect(JSON.parse(fs.readFileSync(launch.configOverlays[0]!, "utf8"))).toMatchObject({
      memory: { backend: "off" },
      models: { offline: true },
    });
    assertAgentLaunch(launch);
    expect(() => assertAgentLaunch(launch)).toThrow(/Unissued or already consumed/);
  });
});

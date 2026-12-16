import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { addChildEnv } from "../child-env";
import { ompChildEnv } from "../omp-process";
import { AGENT_THINKING_LEVELS, isValidOmpModelSelector } from "./parse";
import type { WorkerAuthority } from "./tools";

export interface AgentScope {
  worker?: WorkerAuthority;
  registryDir: string;
  agentId: string;
  threadId: string;
  epoch: number;
}

/** The owner broker's short-lived loopback binding, never its upstream credential. */
export interface AgentModelBinding {
  model: string;
  baseUrl: string;
  capability: string;
  maxTokens: number;
}

/** Standard omp catalog model launch binding using host provider credentials. */
export interface AgentOmpModelBinding {
  readonly kind: "omp";
  readonly provider: string;
  readonly model: string;
  readonly thinkingLevel: string | null;
  readonly maxTokens: number;
  readonly ompPath: string;
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly providerEnv?: NodeJS.ProcessEnv;
}

export type AgentLaunchModel = AgentModelBinding | AgentOmpModelBinding;

export interface AgentLaunch {
  readonly worker?: WorkerAuthority;
  readonly kind: "isolatedAgent";
  readonly transport: "broker" | "omp";
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly lineageDir: string;
  readonly model: string;
  readonly thinking?: string;
  readonly expectedModel: Readonly<{ provider: string; id: string }>;
  readonly configOverlays: readonly string[];
  readonly binding?: AgentModelBinding;
  readonly runDir: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTEXT_WINDOW = 131072;

function checkedBinding(input: AgentModelBinding): AgentModelBinding {
  const { model, baseUrl, capability, maxTokens } = input;
  const endpoint = typeof baseUrl === "string" && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/v1$/.exec(baseUrl);
  if (!endpoint || Number(endpoint[1]) > 65535 ||
      typeof model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model) ||
      typeof capability !== "string" || !/^[a-f0-9]{64}$/i.test(capability) ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > CONTEXT_WINDOW) {
    throw new Error("Invalid isolated agent model binding");
  }
  return Object.freeze({ model, baseUrl, capability, maxTokens });
}

// JSON is a YAML subset. Keep these pins in the private global file for early
// startup and pass it as --config too, at the highest settings precedence.
const CONFIG = JSON.stringify({
  startup: { checkUpdate: false, setupWizard: false },
  update: { auto: false },
  retry: { enabled: false, maxRetries: 0, modelFallback: false, waitForUsageReset: false },
  models: { offline: true, noJudge: true, noSpotlight: true },
  providers: { cacheRetention: "none", cacheWarming: "off" },
  memory: { backend: "off" },
  autolearn: { enabled: false },
  mnemopi: { autoRecall: false, autoRetain: false },
  hindsight: { autoRecall: false, autoRetain: false },
  mcp: { enableProjectConfig: false, shared: false },
  telemetry: { otlpExportEnabled: false },
});

/** Persistent agents require owner-only storage; Windows' emulated mode bits cannot establish an owner-only ACL. */
export function supportsIsolatedAgentStorage(): boolean {
  return process.platform !== "win32" && !!process.getuid && !!fs.constants.O_NOFOLLOW;
}

function owner(): bigint {
  if (!supportsIsolatedAgentStorage()) {
    throw new Error("Cannot enforce isolated agent storage permissions on this platform");
  }
  return BigInt(process.getuid!());
}

function checkRegistry(registryDir: string, uid: bigint): void {
  let current = path.parse(registryDir).root;
  for (const part of registryDir.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { bigint: true });
    // Permit the system sticky temp directory, not an untrusted writable parent.
    const registry = current === registryDir;
    if (!stat.isDirectory() || (stat.uid !== uid && (registry || stat.uid !== 0n)) ||
        ((stat.mode & 0o022n) !== 0n && (registry || !(stat.mode & 0o1000n)))) {
      throw new Error("Unsafe isolated agent registry path");
    }
  }
}

function checkPrivate(stat: fs.BigIntStats, uid: bigint, file: boolean): void {
  if (stat.uid !== uid || (stat.mode & 0o7777n) !== (file ? 0o600n : 0o700n) ||
      (file ? !stat.isFile() || stat.nlink !== 1n : !stat.isDirectory())) {
    throw new Error("Isolated agent storage is not private, owned regular storage");
  }
}

interface Entry {
  dev: bigint;
  ino: bigint;
  bytes?: Buffer;
  /** Also detect removal and recreation on filesystems which recycle inode numbers. */
  ctimeNs?: bigint;
  /** Fresh run directories and the lineage must contain ONLY the entries we created. */
  children?: number;
}

class LaunchStorage {
  private readonly entries = new Map<string, Entry>();
  private readonly uid = owner();

  constructor(private readonly registryDir: string) {
    checkRegistry(registryDir, this.uid);
  }

  private record(location: string, entry: Entry): string {
    const parent = this.entries.get(path.dirname(location));
    if (parent?.children !== undefined) parent.children++;
    this.entries.set(location, entry);
    return location;
  }

  directory(parent: string, name: string, fresh = false): string {
    const location = path.join(parent, name);
    // One component at a time: never mkdir recursively through an unchecked link.
    try {
      fs.mkdirSync(location, { mode: 0o700 });
    } catch (error) {
      if (fresh || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stat = fs.lstatSync(location, { bigint: true });
    checkPrivate(stat, this.uid, false);
    return this.record(location, { dev: stat.dev, ino: stat.ino, children: fresh ? 0 : undefined });
  }

  file(parent: string, name: string, content: string): string {
    const location = path.join(parent, name);
    const bytes = Buffer.from(content);
    const { O_CREAT, O_EXCL, O_NOFOLLOW, O_WRONLY } = fs.constants;
    const fd = fs.openSync(location, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY, 0o600);
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      checkPrivate(stat, this.uid, true);
      fs.writeFileSync(fd, bytes);
      return this.record(location, { dev: stat.dev, ino: stat.ino, bytes });
    } finally {
      fs.closeSync(fd);
    }
  }

  verify(): void {
    if (owner() !== this.uid) throw new Error("Isolated agent owner changed");
    checkRegistry(this.registryDir, this.uid);
    // Map order checks parents before descendants, including shared ancestors.
    for (const [location, entry] of this.entries) {
      const current = fs.lstatSync(location, { bigint: true });
      checkPrivate(current, this.uid, entry.bytes !== undefined);
      if (current.dev !== entry.dev || current.ino !== entry.ino ||
          (entry.ctimeNs !== undefined && entry.ctimeNs !== current.ctimeNs)) {
        throw new Error("Isolated agent storage changed");
      }
      if (entry.bytes || entry.children !== undefined) entry.ctimeNs = current.ctimeNs;
      if (entry.bytes) {
        const fd = fs.openSync(location, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
          const stat = fs.fstatSync(fd, { bigint: true });
          checkPrivate(stat, this.uid, true);
          if (stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size !== BigInt(entry.bytes.length) ||
              !fs.readFileSync(fd).equals(entry.bytes)) throw new Error("Isolated agent configuration changed");
        } finally {
          fs.closeSync(fd);
        }
      } else if (entry.children !== undefined && fs.readdirSync(location).length !== entry.children) {
        throw new Error("Isolated agent directory changed");
      }
    }
  }
}

const issued = new WeakMap<AgentLaunch, LaunchStorage>();

interface CheckedOmpModel {
  provider: string;
  model: string;
  selector: string;
  thinkingLevel: string | null;
  maxTokens: number;
  ompPath: string;
  hostEnv?: NodeJS.ProcessEnv;
  providerEnv?: NodeJS.ProcessEnv;
}

function checkedOmpModel(input: AgentOmpModelBinding): CheckedOmpModel {
  const { provider, model, thinkingLevel, maxTokens, ompPath, hostEnv, providerEnv } = input;
  const selector = `${provider}/${model}`;
  if (typeof provider !== "string" || typeof model !== "string" || provider.includes("/") ||
      !isValidOmpModelSelector(selector) ||
      (thinkingLevel !== null && (typeof thinkingLevel !== "string" || !(AGENT_THINKING_LEVELS as readonly string[]).includes(thinkingLevel))) ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > CONTEXT_WINDOW ||
      typeof ompPath !== "string" || !ompPath.trim() || ompPath.includes("\0")) {
    throw new Error("Invalid isolated agent omp model binding");
  }
  return { provider, model, selector, thinkingLevel, maxTokens, ompPath, hostEnv, providerEnv };
}

/** Host-only. The knowledge workspace is never a launch cwd, home or session root. */
export function buildAgentLaunch(scope: AgentScope, model: AgentLaunchModel): AgentLaunch {
  const { registryDir, agentId, threadId, epoch } = scope;
  if (typeof registryDir !== "string" || !path.isAbsolute(registryDir) || path.resolve(registryDir) !== registryDir ||
      registryDir === path.parse(registryDir).root || registryDir.includes("\0") ||
      typeof agentId !== "string" || !UUID.test(agentId) || typeof threadId !== "string" || !UUID.test(threadId) ||
      !Number.isSafeInteger(epoch) || epoch < 0) throw new Error("Invalid isolated agent scope");
  let ompModel: CheckedOmpModel | null = null;
  let binding: AgentModelBinding | null = null;
  if ("kind" in model) ompModel = checkedOmpModel(model);
  else binding = checkedBinding(model);
  const grants = scope.worker;
  if (grants && (!grants.current() || ![...grants.sources, ...Object.keys(grants.files), ...grants.tests].every((id) => UUID.test(id)))) {
    throw new Error("Invalid worker authority");
  }
  const worker = grants && Object.freeze({
    sources: Object.freeze([...grants.sources]), files: Object.freeze({ ...grants.files }),
    tests: Object.freeze([...grants.tests]), current: grants.current.bind(grants),
  });
  const storage = new LaunchStorage(registryDir);
  const agents = storage.directory(registryDir, "agents");
  const root = storage.directory(agents, agentId.toLowerCase());
  storage.directory(root, "workspace");
  const contexts = storage.directory(root, "contexts");
  const thread = storage.directory(contexts, threadId.toLowerCase());
  const generation = storage.directory(thread, String(epoch));
  const runs = storage.directory(root, "runs");
  const id = randomUUID();
  const runDir = storage.directory(runs, id, true);
  const lineageDir = storage.directory(generation, id, true);
  const cwd = storage.directory(runDir, "cwd", true);
  const temp = storage.directory(runDir, "tmp", true);

  if (ompModel) {
    const overlay = storage.directory(runDir, "overlay", true);
    const config = storage.file(overlay, "config.yml", CONFIG);
    const env: NodeJS.ProcessEnv = {
      ...addChildEnv(ompChildEnv(ompModel.ompPath, ompModel.hostEnv), ompModel.providerEnv),
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      HINDSIGHT_AUTO_RETAIN: "false",
      HINDSIGHT_AUTO_RECALL: "false",
    };
    Object.setPrototypeOf(env, null);
    Object.freeze(env);
    storage.verify();
    const launch: AgentLaunch = Object.freeze({
      kind: "isolatedAgent",
      transport: "omp",
      worker,
      env,
      cwd,
      lineageDir,
      model: ompModel.selector,
      ...(ompModel.thinkingLevel !== null ? { thinking: ompModel.thinkingLevel } : {}),
      expectedModel: Object.freeze({ provider: ompModel.provider, id: ompModel.model }),
      configOverlays: Object.freeze([config]),
      runDir,
    });
    issued.set(launch, storage);
    return launch;
  }

  const brokerBinding = binding!;
  const home = storage.directory(runDir, "home", true);
  // No env merge, not even locale or PATH from the owner process. Hindsight's
  // switches are env-backed and take precedence over all configuration layers.
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: storage.directory(runDir, "config", true),
    XDG_CACHE_HOME: storage.directory(runDir, "cache", true),
    XDG_DATA_HOME: storage.directory(runDir, "data", true),
    XDG_STATE_HOME: storage.directory(runDir, "state", true),
    XDG_RUNTIME_DIR: storage.directory(runDir, "runtime", true),
    APPDATA: storage.directory(runDir, "appdata", true),
    LOCALAPPDATA: storage.directory(runDir, "localappdata", true),
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    HINDSIGHT_AUTO_RETAIN: "false",
    HINDSIGHT_AUTO_RECALL: "false",
  };
  Object.setPrototypeOf(env, null);
  Object.freeze(env);
  const omp = storage.directory(home, ".omp", true);
  const agent = storage.directory(omp, "agent", true);
  const config = storage.file(agent, "config.yml", CONFIG);
  const { baseUrl, capability, maxTokens, model: idInProvider } = brokerBinding;
  storage.file(agent, "models.yml", JSON.stringify({
    providers: {
      isolated: {
        baseUrl,
        api: "openai-completions",
        apiKey: capability,
        models: [{ id: idInProvider, name: idInProvider, contextWindow: CONTEXT_WINDOW, maxTokens, reasoning: false }],
      },
    },
  }));
  storage.verify();
  // Deep freeze all issued fields, including the copied binding. Only this
  // exact object (never a clone, wire record or caller proxy) is redeemable.
  const launch: AgentLaunch = Object.freeze({
    kind: "isolatedAgent",
    transport: "broker",
    worker,
    env,
    cwd,
    lineageDir,
    model: `isolated/${brokerBinding.model}`,
    expectedModel: Object.freeze({ provider: "isolated", id: brokerBinding.model }),
    configOverlays: Object.freeze([config]),
    binding: brokerBinding,
    runDir,
  });
  issued.set(launch, storage);
  return launch;
}

/** Consume synchronously immediately before spawn. A failed check also burns the launch. */
export function assertAgentLaunch(launch: AgentLaunch): void {
  const storage = issued.get(launch);
  if (!storage) throw new Error("Unissued or already consumed isolated agent launch");
  issued.delete(launch);
  storage.verify();
}

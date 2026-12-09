import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  gitBlobSha,
  OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
  Registry,
  type CustomizationsHttpFetch,
  type OmpConfigRunner,
} from "@omp-ui/core";
import {
  CACHE_MAX_ENTRIES,
  CustomizationsService,
  LISTING_TTL_MS,
  registerCustomizationsHandlers,
} from "./customizations";
import { MainBackend } from "./backend";
import { seedRegistry } from "./test/fixtures";

vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8"),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));

const win = {
  isDestroyed: () => false,
  webContents: { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: () => {} },
};

let base: string;
let registryFile: string;
let agentDir: string;
let registeredDir: string;
let unregisteredDir: string;
const backends: MainBackend[] = [];

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-customizations-"));
  registryFile = path.join(base, "registry.json");
  agentDir = path.join(base, "agent");
  registeredDir = path.join(base, "registered");
  unregisteredDir = path.join(base, "unregistered");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(registeredDir, { recursive: true });
  fs.mkdirSync(unregisteredDir, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.XDG_DATA_HOME;
});

afterEach(async () => {
  await Promise.all(backends.splice(0).map((be) => be.killAll()));
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, 30_000);

function jsonFetchResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeService(opts: {
  fetch?: CustomizationsHttpFetch;
  runner?: OmpConfigRunner;
  now?: () => number;
  ompPath?: () => string | null;
  ompVersion?: () => Promise<string | null> | string | null;
  onCatalogMutated?: () => void;
  broadcast?: () => Promise<void>;
} = {}) {
  const registry = Registry.load(registryFile);
  const service = new CustomizationsService({
    registry,
    broadcast: opts.broadcast ?? (async () => {}),
    ompPath: opts.ompPath ?? (() => "/usr/local/bin/omp"),
    ompVersion: opts.ompVersion ?? (() => "1.2.3"),
    registeredProjectPath: (cwd) => {
      if (cwd !== registeredDir) throw new Error("that project is not registered here");
      return cwd;
    },
    onCatalogMutated: opts.onCatalogMutated,
    env: { HOME: base, PI_CODING_AGENT_DIR: agentDir },
    fetch: opts.fetch,
    runner: opts.runner,
    now: opts.now,
  });
  return { registry, service };
}

describe("CustomizationsService caching & deduplication", () => {
  it("caches browseGithubMcp within 5-min TTL, misses after TTL, and bypasses on refresh: true", async () => {
    let clock = 1_000;
    const fetchMock = vi.fn<CustomizationsHttpFetch>(async () =>
      jsonFetchResponse({ servers: [], metadata: {} }),
    );
    const { service } = makeService({ fetch: fetchMock, now: () => clock });

    await service.browseGithubMcp({ search: "context7" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += LISTING_TTL_MS - 1;
    await service.browseGithubMcp({ search: "context7" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 1;
    await service.browseGithubMcp({ search: "context7" });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await service.browseGithubMcp({ search: "context7", refresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("evicts oldest cache entries past CACHE_MAX_ENTRIES (32)", async () => {
    const fetchMock = vi.fn<CustomizationsHttpFetch>(async () =>
      jsonFetchResponse({ servers: [], metadata: {} }),
    );
    const { service } = makeService({ fetch: fetchMock, now: () => 1_000 });

    for (let i = 0; i < CACHE_MAX_ENTRIES + 1; i++) {
      await service.browseGithubMcp({ search: `q-${i}` });
    }
    expect(fetchMock).toHaveBeenCalledTimes(CACHE_MAX_ENTRIES + 1);

    // q-0 was evicted; q-1 is still cached.
    await service.browseGithubMcp({ search: "q-1" });
    expect(fetchMock).toHaveBeenCalledTimes(CACHE_MAX_ENTRIES + 1);

    await service.browseGithubMcp({ search: "q-0" });
    expect(fetchMock).toHaveBeenCalledTimes(CACHE_MAX_ENTRIES + 2);
  });

  it("deduplicates concurrent identical browse requests and evicts failed promises", async () => {
    const first = Promise.withResolvers<Awaited<ReturnType<CustomizationsHttpFetch>>>();
    const second = Promise.withResolvers<Awaited<ReturnType<CustomizationsHttpFetch>>>();
    let call = 0;

    const fetchMock = vi.fn<CustomizationsHttpFetch>(() => {
      call += 1;
      if (call === 1) return first.promise;
      if (call === 2) return second.promise;
      return Promise.resolve(jsonFetchResponse({ skills: [] }));
    });

    const { service } = makeService({ fetch: fetchMock, now: () => 5_000 });

    const p1 = service.browseGithubMcp({ search: "shared" });
    const p2 = service.browseGithubMcp({ search: "shared" });
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.resolve(jsonFetchResponse({ servers: [], metadata: {} }));
    await Promise.all([p1, p2]);

    // Failed promise is evicted immediately so retry re-fetches.
    const f1 = service.browseSkillsSh({ search: "flaky" });
    second.reject(new Error("network down"));
    await expect(f1).rejects.toThrow("Could not reach skills.sh");

    await expect(service.browseSkillsSh({ search: "flaky" })).resolves.toMatchObject({ skills: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("defaults browseSkillsSh cache key page to 0 and does not collide with page 1", async () => {
    const fetchMock = vi.fn<CustomizationsHttpFetch>(async () =>
      jsonFetchResponse({ skills: [] }),
    );
    const { service } = makeService({ fetch: fetchMock, now: () => 1_000 });

    await service.browseSkillsSh({ feed: "all-time" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Omitted page shares cache with explicit page: 0.
    await service.browseSkillsSh({ feed: "all-time", page: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // page: 1 must not collide with page: 0.
    await service.browseSkillsSh({ feed: "all-time", page: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caches and deduplicates readSkillsShFile via service and handler", async () => {
    const bytes = new TextEncoder().encode("#!/bin/sh\necho hi\n");
    const sha = gitBlobSha(bytes);
    const commit = "a".repeat(40);
    const deferred = Promise.withResolvers<Awaited<ReturnType<CustomizationsHttpFetch>>>();
    const fetchMock = vi.fn<CustomizationsHttpFetch>(() => deferred.promise);
    const { service } = makeService({ fetch: fetchMock, now: () => 2_000 });
    const handlers = registerCustomizationsHandlers(service);

    const req = {
      repo: "acme/skills",
      commit,
      rootPath: "skills/demo",
      relPath: "run.sh",
      expectedSha: sha,
    };
    const p1 = handlers[CH.customizationsReadSkillsShFile](req);
    const p2 = service.readSkillsShFile(req);
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    deferred.resolve(new Response(bytes, { status: 200 }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.text).toBe("#!/bin/sh\necho hi\n");
    expect(r2).toEqual(r1);

    // Subsequent read hits cache without another fetch.
    await expect(service.readSkillsShFile(req)).resolves.toEqual(r1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("CustomizationsService mutation queue & cache invalidation", () => {
  it("serializes concurrent mutations strictly without overlap", async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const firstGate = Promise.withResolvers<void>();
    const firstStarted = Promise.withResolvers<void>();

    const runner: OmpConfigRunner = async (args) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const label = args.join(" ");
      order.push(`start:${label}`);
      if (label.includes("repo-a")) {
        firstStarted.resolve();
        await firstGate.promise;
      }
      order.push(`end:${label}`);
      active -= 1;
      return "ok";
    };

    const { service } = makeService({ runner });

    const p1 = service.manageMarketplace({ action: "add", target: "owner/repo-a" });
    const p2 = service.manageMarketplace({ action: "update", target: "owner/repo-b" });
    await firstStarted.promise;
    expect(order).toHaveLength(1);
    firstGate.resolve();
    await Promise.all([p1, p2]);

    expect(maxActive).toBe(1);
    expect(order[0]).toContain("start:");
    expect(order[1]).toContain("end:");
    expect(order[2]).toContain("start:");
    expect(order[3]).toContain("end:");
  });

  it("does not clear plugin cache or call onCatalogMutated on dryRun, but does on real writes", async () => {
    const onCatalogMutated = vi.fn();
    let discoverCalls = 0;

    const runner: OmpConfigRunner = async (args) => {
      if (args[0] === "plugin" && args[1] === "discover") {
        discoverCalls += 1;
        return JSON.stringify([]);
      }
      return "done";
    };

    const { service } = makeService({ runner, onCatalogMutated, now: () => 1_000 });

    await service.discoverPlugins({});
    expect(discoverCalls).toBe(1);

    await service.pluginAction({ action: "install", pluginId: "foo@bar", dryRun: true });
    expect(onCatalogMutated).not.toHaveBeenCalled();

    // Still cached after dryRun
    await service.discoverPlugins({});
    expect(discoverCalls).toBe(1);

    // Real write clears cache and invokes onCatalogMutated
    await service.pluginAction({ action: "install", pluginId: "foo@bar", dryRun: false });
    expect(onCatalogMutated).toHaveBeenCalledTimes(1);

    await service.discoverPlugins({});
    expect(discoverCalls).toBe(2);
  });
});

describe("CustomizationsService status, sources & project gate", () => {
  it("degrades gracefully when ompPath is null or CLI commands fail", async () => {
    const { service: noOmp } = makeService({ ompPath: () => null });
    const s1 = await noOmp.status(null);
    expect(s1.ompAvailable).toBe(false);
    expect(s1.ompVersion).toBeNull();
    expect(s1.marketplaces).toEqual([]);
    expect(s1.installedPlugins).toEqual([]);
    expect(s1.officialMarketplaceConnected).toBe(false);
    expect(s1.errors).toEqual([]);

    const failingRunner: OmpConfigRunner = async () => {
      throw new Error("omp crashed");
    };
    const { service: brokenOmp } = makeService({
      ompPath: () => "/usr/local/bin/omp",
      runner: failingRunner,
    });
    const s2 = await brokenOmp.status(null);
    expect(s2.ompAvailable).toBe(true);
    expect(s2.marketplaces).toEqual([]);
    expect(s2.installedPlugins).toEqual([]);
    expect(s2.errors.length).toBeGreaterThanOrEqual(2);
  });

  it("detects officialMarketplaceConnected from omp/19.4.4 plain text and disk registry, and persists setSources", async () => {
    const broadcast = vi.fn(async () => {});
    const runner: OmpConfigRunner = async (args) => {
      if (args[1] === "marketplace") {
        return [
          "Configured Marketplaces:",
          "",
          `  ${OFFICIAL_ANTHROPIC_MARKETPLACE_NAME}  anthropics/claude-plugins-official`,
          "",
        ].join("\n");
      }
      return JSON.stringify({ npm: [], marketplace: [] });
    };
    const { service, registry } = makeService({ runner, broadcast });

    const status = await service.status(registeredDir);
    expect(status.officialMarketplaceConnected).toBe(true);
    expect(status.marketplaces).toHaveLength(1);

    // Also verify disk-backed marketplaces.json detection without an injected runner.
    const ompRoot = path.join(base, ".omp");
    fs.mkdirSync(ompRoot, { recursive: true });
    fs.writeFileSync(
      path.join(ompRoot, "marketplaces.json"),
      JSON.stringify({
        version: 1,
        marketplaces: [
          {
            name: OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
            sourceUri: "anthropics/claude-plugins-official",
            sourceType: "github",
            catalogPath: path.join(ompRoot, "missing.json"),
          },
        ],
      }),
    );
    const { service: diskService } = makeService({ ompPath: () => "/nonexistent/omp" });
    const diskStatus = await diskService.status(registeredDir);
    expect(diskStatus.officialMarketplaceConnected).toBe(true);
    expect(diskStatus.marketplaces).toEqual([
      {
        name: OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
        source: "anthropics/claude-plugins-official",
        pluginCount: null,
      },
    ]);

    await service.setSources({ githubMcp: false, skillsSh: true, skillshare: false });
    expect(registry.getSetting("customizationsSources")).toEqual({
      githubMcp: false,
      skillsSh: true,
      skillshare: false,
    });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it("rejects unregistered project paths across project-scoped methods", async () => {
    const { service } = makeService();
    const handlers = registerCustomizationsHandlers(service);

    await expect(handlers[CH.customizationsStatus](unregisteredDir)).rejects.toThrow(
      "that project is not registered here",
    );
    await expect(
      Promise.resolve().then(() =>
        handlers[CH.customizationsInstallMcp]({
          projectCwd: null,
          scope: { kind: "project", projectCwd: unregisteredDir },
          name: "ctx",
          transport: "http",
          url: "https://example.com/mcp",
        }),
      ),
    ).rejects.toThrow("that project is not registered here");
    await expect(
      Promise.resolve().then(() =>
        handlers[CH.customizationsSkillshareAction]({
          action: "install",
          spec: "@acme/demo",
          scope: { kind: "project", projectCwd: unregisteredDir },
        }),
      ),
    ).rejects.toThrow("that project is not registered here");
  });

  it("ignores stale top-level projectCwd when skillshareAction is explicitly user-scoped", async () => {
    const runner = vi.fn<OmpConfigRunner>(async () => "Installed\n");
    const { service } = makeService({ runner });
    const res = await service.skillshareAction({
      action: "install",
      spec: "@acme/demo",
      scope: { kind: "user" },
      projectCwd: unregisteredDir,
    });
    expect(res.ok).toBe(true);
    expect(runner).toHaveBeenCalledWith(
      ["skill", "install", "@acme/demo", "-g"],
      expect.objectContaining({ cwd: os.homedir() }),
    );
  });
});

describe("MainBackend remote-scope boundary for customizationsInstallMcp", () => {
  it("refuses env or headers on remote scope and allows credential-free installs", async () => {
    seedRegistry(registryFile, {
      projects: [
        {
          path: registeredDir,
          name: "registered",
          addedAt: "2026-08-01T00:00:00.000Z",
          lastModel: null,
          lastThinkingLevel: null,
          lastAdvisor: null,
          lastAdvisorModel: null,
          defaultModel: null,
          defaultAdvisorModel: null,
          browserClock: false,
          councilRoster: null,
          knowledgeHome: null,
          repositoryKey: null,
          icon: null,
        },
      ],
    });
    const be = new MainBackend(win as never, registryFile, { appVersion: "1.2.3" });
    backends.push(be);

    const remote = be.handlers("remote").request;

    await expect(
      Promise.resolve().then(() =>
        remote[CH.customizationsInstallMcp]({
          projectCwd: null,
          scope: { kind: "user" },
          name: "with-env",
          transport: "stdio",
          command: "npx",
          args: ["-y", "demo"],
          env: { API_KEY: "secret" },
        }),
      ),
    ).rejects.toThrow("Installing an MCP server with credentials is only available in the desktop app.");

    await expect(
      Promise.resolve().then(() =>
        remote[CH.customizationsInstallMcp]({
          projectCwd: null,
          scope: { kind: "user" },
          name: "with-headers",
          transport: "http",
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer tok" },
        }),
      ),
    ).rejects.toThrow("Installing an MCP server with credentials is only available in the desktop app.");

    const result = await remote[CH.customizationsInstallMcp]({
      projectCwd: null,
      scope: { kind: "user" },
      name: "no-creds",
      transport: "http",
      url: "https://example.com/mcp",
      env: {},
      headers: {},
    });
    expect(result.servers.some((s) => s.name === "no-creds")).toBe(true);
  });
});

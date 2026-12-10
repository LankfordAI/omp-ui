import {
  CH,
  OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
  OFFICIAL_ANTHROPIC_MARKETPLACE_REPO,
  discoverPlugins,
  fetchGitHubMcpPage,
  fetchSkillsShPage,
  installSkillsShSkill,
  listInstalledLocalSkills,
  listInstalledPlugins,
  listMarketplaces,
  manageMarketplace,
  previewSkillsShInstall,
  readInstalledOmpVersionCached,
  readSkillsShFile,
  removeLocalSkill,
  removeMcpServer,
  resolveMcpServers,
  runPluginAction,
  runSkillshareAction,
  searchSkillshare,
  upsertMcpServer,
  type CustomizationScope,
  type CustomizationsBrowseGithubMcpRequest,
  type CustomizationsBrowseSkillshareRequest,
  type CustomizationsBrowseSkillsShRequest,
  type CustomizationsDiscoverPluginsRequest,
  type CustomizationsHttpFetch,
  type CustomizationsInstallSkillsShRequest,
  type CustomizationsManageMarketplaceRequest,
  type CustomizationsPluginActionRequest,
  type CustomizationsPluginActionResult,
  type CustomizationsPreviewSkillsShRequest,
  type CustomizationsReadSkillsShFileRequest,
  type CustomizationsRemoveLocalSkillRequest,
  type CustomizationsSkillshareActionRequest,
  type CustomizationsSkillshareActionResult,
  type CustomizationsSourcePrefs,
  type CustomizationsStatus,
  type GitHubMcpPage,
  type InstalledLocalSkill,
  type McpRemoveServerRequest,
  type McpServersResult,
  type McpUpsertServerRequest,
  type OmpCliContext,
  type OmpConfigRunner,
  type OmpInstalledPlugin,
  type OmpMarketplaceSummary,
  type OmpPluginCatalogEntry,
  type Registry,
  type RequestHandlers,
  type SkillshareSearchResult,
  type SkillsShFileContent,
  type SkillsShInstallPreview,
  type SkillsShPage,
} from "@omp-ui/core";

export const LISTING_TTL_MS = 5 * 60_000;
export const CACHE_MAX_ENTRIES = 32;

export interface CustomizationsServiceDeps {
  registry: Registry;
  broadcast: () => Promise<void>;
  ompPath: () => string | null;
  ompVersion?: () => Promise<string | null> | string | null;
  registeredProjectPath: (projectCwd: string) => string;
  onCatalogMutated?: () => void;
  env?: NodeJS.ProcessEnv;
  fetch?: CustomizationsHttpFetch;
  runner?: OmpConfigRunner;
  now?: () => number;
}

interface CacheEntry<T> {
  at: number;
  pending: boolean;
  promise: Promise<T>;
}

class TimedLruCache<T> {
  readonly #entries = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number,
  ) {}

  getOrFetch(key: string, refresh: boolean, load: () => Promise<T>): Promise<T> {
    if (!refresh) {
      const existing = this.#entries.get(key);
      if (existing) {
        if (existing.pending || this.now() - existing.at < this.ttlMs) {
          this.#entries.delete(key);
          this.#entries.set(key, existing);
          return existing.promise;
        }
        this.#entries.delete(key);
      }
    }

    const promise = Promise.resolve().then(load);
    const entry: CacheEntry<T> = { at: this.now(), pending: true, promise };
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    while (this.#entries.size > this.maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }

    // Track settlement without creating an unhandled rejection.
    void promise.then(
      () => {
        if (this.#entries.get(key) === entry) {
          entry.pending = false;
          entry.at = this.now();
        }
      },
      () => {
        if (this.#entries.get(key) === entry) {
          this.#entries.delete(key);
        }
      },
    );

    return promise;
  }

  clear(): void {
    this.#entries.clear();
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Customizations Store main-process service (#1641):
 * - 5-minute TTL bounded LRU caches with in-flight deduplication
 * - Single serialized mutation queue for all disk and CLI writes
 * - Registered project gate on every project-scoped operation
 */
export class CustomizationsService {
  readonly #now: () => number;
  readonly #githubMcpCache: TimedLruCache<GitHubMcpPage>;
  readonly #skillsShCache: TimedLruCache<SkillsShPage>;
  readonly #skillsShFileCache: TimedLruCache<SkillsShFileContent>;
  readonly #pluginsCache: TimedLruCache<OmpPluginCatalogEntry[]>;
  #mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: CustomizationsServiceDeps) {
    this.#now = deps.now ?? Date.now;
    this.#githubMcpCache = new TimedLruCache(CACHE_MAX_ENTRIES, LISTING_TTL_MS, this.#now);
    this.#skillsShCache = new TimedLruCache(CACHE_MAX_ENTRIES, LISTING_TTL_MS, this.#now);
    this.#skillsShFileCache = new TimedLruCache(CACHE_MAX_ENTRIES, LISTING_TTL_MS, this.#now);
    this.#pluginsCache = new TimedLruCache(CACHE_MAX_ENTRIES, LISTING_TTL_MS, this.#now);
  }

  #env(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
  }

  #cliCtx(projectCwd: string | null): OmpCliContext {
    return {
      ompPath: this.deps.ompPath(),
      projectCwd,
      env: this.#env(),
    };
  }

  #validateProjectCwd(projectCwd: string | null | undefined): string | null {
    if (projectCwd == null) return null;
    return this.deps.registeredProjectPath(projectCwd);
  }

  #validateScope(scope: CustomizationScope): CustomizationScope {
    if (scope.kind === "project") {
      return {
        kind: "project",
        projectCwd: this.deps.registeredProjectPath(scope.projectCwd),
      };
    }
    return scope;
  }

  #enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#mutationQueue.then(fn, fn);
    this.#mutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async status(projectCwd: string | null): Promise<CustomizationsStatus> {
    const validCwd = this.#validateProjectCwd(projectCwd);
    const sources = this.deps.registry.getSetting("customizationsSources");
    const ompPath = this.deps.ompPath();
    const ompAvailable = Boolean(ompPath);
    const env = this.#env();
    const errors: string[] = [];

    // `disabledExtensions` layer semantics depend on the installed binary (#1688).
    const statusOmpVersion = await readInstalledOmpVersionCached(ompPath);
    const mcpServers = await resolveMcpServers(validCwd, env, statusOmpVersion);
    const installedSkills = listInstalledLocalSkills(validCwd, env);

    let ompVersion: string | null = null;
    let marketplaces: OmpMarketplaceSummary[] = [];
    let installedPlugins: OmpInstalledPlugin[] = [];

    if (ompAvailable) {
      if (this.deps.ompVersion) {
        try {
          ompVersion = await this.deps.ompVersion();
        } catch (err) {
          errors.push(`omp version: ${errorMessage(err)}`);
        }
      }
      const ctx = this.#cliCtx(validCwd);
      const [mpResult, pluginsResult] = await Promise.all([
        listMarketplaces(ctx, this.deps.runner).catch((err: unknown) => {
          errors.push(`marketplaces: ${errorMessage(err)}`);
          return [] as OmpMarketplaceSummary[];
        }),
        listInstalledPlugins(ctx, this.deps.runner).catch((err: unknown) => {
          errors.push(`plugins: ${errorMessage(err)}`);
          return [] as OmpInstalledPlugin[];
        }),
      ]);
      marketplaces = mpResult;
      installedPlugins = pluginsResult;
    }

    const officialMarketplaceConnected = marketplaces.some(
      (m) =>
        m.name === OFFICIAL_ANTHROPIC_MARKETPLACE_NAME ||
        m.source.includes(OFFICIAL_ANTHROPIC_MARKETPLACE_REPO),
    );

    return {
      ompAvailable,
      ompVersion,
      sources,
      marketplaces,
      officialMarketplaceConnected,
      installedPlugins,
      installedSkills,
      mcpServers,
      errors,
    };
  }

  browseGithubMcp(req: CustomizationsBrowseGithubMcpRequest): Promise<GitHubMcpPage> {
    const key = JSON.stringify([
      req.cursor ?? null,
      (req.search ?? "").trim(),
      req.limit ?? null,
    ]);
    return this.#githubMcpCache.getOrFetch(key, Boolean(req.refresh), () =>
      fetchGitHubMcpPage(req, this.deps.fetch, this.#now),
    );
  }

  browseSkillsSh(req: CustomizationsBrowseSkillsShRequest): Promise<SkillsShPage> {
    const key = JSON.stringify([
      req.feed ?? "all-time",
      req.page ?? 0,
      (req.search ?? "").trim(),
      req.limit ?? null,
    ]);
    return this.#skillsShCache.getOrFetch(key, Boolean(req.refresh), () =>
      fetchSkillsShPage(req, this.deps.fetch, this.#now),
    );
  }

  previewSkillsSh(req: CustomizationsPreviewSkillsShRequest): Promise<SkillsShInstallPreview> {
    const scope = this.#validateScope(req.scope);
    return previewSkillsShInstall({ ...req, scope }, this.#env(), this.deps.fetch, this.#now);
  }

  readSkillsShFile(req: CustomizationsReadSkillsShFileRequest): Promise<SkillsShFileContent> {
    const key = JSON.stringify([
      req.repo,
      req.commit,
      req.rootPath,
      req.relPath,
      req.expectedSha,
    ]);
    return this.#skillsShFileCache.getOrFetch(key, false, () =>
      readSkillsShFile(req, this.deps.fetch, this.#now),
    );
  }

  browseSkillshare(req: CustomizationsBrowseSkillshareRequest): Promise<SkillshareSearchResult> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    return searchSkillshare(this.#cliCtx(validCwd), { ...req, projectCwd: validCwd }, this.deps.runner);
  }

  discoverPlugins(req: CustomizationsDiscoverPluginsRequest): Promise<OmpPluginCatalogEntry[]> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    const key = JSON.stringify([
      (req.marketplace ?? "").trim(),
      (req.query ?? "").trim(),
      validCwd,
    ]);
    return this.#pluginsCache.getOrFetch(key, Boolean(req.refresh), () =>
      discoverPlugins(this.#cliCtx(validCwd), { ...req, projectCwd: validCwd }, this.deps.runner),
    );
  }

  manageMarketplace(
    req: CustomizationsManageMarketplaceRequest,
  ): Promise<{ ok: boolean; output: string }> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    return this.#enqueueMutation(async () => {
      try {
        const result = await manageMarketplace(
          this.#cliCtx(validCwd),
          { ...req, projectCwd: validCwd },
          this.deps.runner,
        );
        this.#pluginsCache.clear();
        this.deps.onCatalogMutated?.();
        return result;
      } catch (err) {
        if (req.action === "add" && /already exists/i.test(errorMessage(err))) {
          this.#pluginsCache.clear();
        }
        throw err;
      }
    });
  }

  installMcp(req: McpUpsertServerRequest): Promise<McpServersResult> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    const scope = this.#validateScope(req.scope);
    return this.#enqueueMutation(async () => {
      const result = await upsertMcpServer(
        { ...req, projectCwd: validCwd, scope },
        this.#env(),
        await readInstalledOmpVersionCached(this.deps.ompPath()),
      );
      this.deps.onCatalogMutated?.();
      return result;
    });
  }

  removeMcp(req: McpRemoveServerRequest): Promise<McpServersResult> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    const scope = this.#validateScope(req.scope);
    return this.#enqueueMutation(async () => {
      const result = await removeMcpServer(
        { ...req, projectCwd: validCwd, scope },
        this.#env(),
        await readInstalledOmpVersionCached(this.deps.ompPath()),
      );
      this.deps.onCatalogMutated?.();
      return result;
    });
  }

  pluginAction(req: CustomizationsPluginActionRequest): Promise<CustomizationsPluginActionResult> {
    const validCwd = this.#validateProjectCwd(req.projectCwd);
    const scope = req.scope ? this.#validateScope(req.scope) : undefined;
    const normalized: CustomizationsPluginActionRequest = {
      ...req,
      projectCwd: validCwd,
      ...(scope ? { scope } : {}),
    };
    if (req.dryRun) {
      return runPluginAction(this.#cliCtx(validCwd), normalized, this.deps.runner);
    }
    return this.#enqueueMutation(async () => {
      const result = await runPluginAction(this.#cliCtx(validCwd), normalized, this.deps.runner);
      this.#pluginsCache.clear();
      this.deps.onCatalogMutated?.();
      return result;
    });
  }

  installSkillsSh(req: CustomizationsInstallSkillsShRequest): Promise<InstalledLocalSkill> {
    const scope = this.#validateScope(req.scope);
    return this.#enqueueMutation(async () => {
      const result = await installSkillsShSkill(
        { ...req, scope },
        this.#env(),
        this.deps.fetch,
        this.#now,
      );
      this.deps.onCatalogMutated?.();
      return result;
    });
  }

  removeLocalSkill(req: CustomizationsRemoveLocalSkillRequest): Promise<void> {
    const scope = this.#validateScope(req.scope);
    return this.#enqueueMutation(async () => {
      removeLocalSkill({ ...req, scope }, this.#env());
      this.deps.onCatalogMutated?.();
    });
  }

  skillshareAction(
    req: CustomizationsSkillshareActionRequest,
  ): Promise<CustomizationsSkillshareActionResult> {
    const scope = req.scope ? this.#validateScope(req.scope) : undefined;
    const effectiveCwd =
      scope?.kind === "project"
        ? scope.projectCwd
        : scope?.kind === "user"
          ? null
          : this.#validateProjectCwd(req.projectCwd);
    return this.#enqueueMutation(async () => {
      const result = await runSkillshareAction(
        this.#cliCtx(effectiveCwd),
        { ...req, projectCwd: effectiveCwd, ...(scope ? { scope } : {}) },
        this.deps.runner,
      );
      this.deps.onCatalogMutated?.();
      return result;
    });
  }

  async setSources(prefs: CustomizationsSourcePrefs): Promise<void> {
    this.deps.registry.setSetting("customizationsSources", {
      githubMcp: Boolean(prefs.githubMcp),
      skillsSh: Boolean(prefs.skillsSh),
      skillshare: Boolean(prefs.skillshare),
    });
    await this.deps.broadcast();
  }
}

export type CustomizationsHandlerChannels =
  | typeof CH.customizationsStatus
  | typeof CH.customizationsBrowseGithubMcp
  | typeof CH.customizationsBrowseSkillsSh
  | typeof CH.customizationsPreviewSkillsSh
  | typeof CH.customizationsReadSkillsShFile
  | typeof CH.customizationsBrowseSkillshare
  | typeof CH.customizationsDiscoverPlugins
  | typeof CH.customizationsManageMarketplace
  | typeof CH.customizationsInstallMcp
  | typeof CH.customizationsRemoveMcp
  | typeof CH.customizationsPluginAction
  | typeof CH.customizationsInstallSkillsSh
  | typeof CH.customizationsRemoveLocalSkill
  | typeof CH.customizationsSkillshareAction
  | typeof CH.setCustomizationsSources;

export function registerCustomizationsHandlers(
  service: CustomizationsService,
): Pick<RequestHandlers, CustomizationsHandlerChannels> {
  return {
    [CH.customizationsStatus]: (projectCwd) => service.status(projectCwd),
    [CH.customizationsBrowseGithubMcp]: (req) => service.browseGithubMcp(req),
    [CH.customizationsBrowseSkillsSh]: (req) => service.browseSkillsSh(req),
    [CH.customizationsPreviewSkillsSh]: (req) => service.previewSkillsSh(req),
    [CH.customizationsReadSkillsShFile]: (req) => service.readSkillsShFile(req),
    [CH.customizationsBrowseSkillshare]: (req) => service.browseSkillshare(req),
    [CH.customizationsDiscoverPlugins]: (req) => service.discoverPlugins(req),
    [CH.customizationsManageMarketplace]: (req) => service.manageMarketplace(req),
    [CH.customizationsInstallMcp]: (req) => service.installMcp(req),
    [CH.customizationsRemoveMcp]: (req) => service.removeMcp(req),
    [CH.customizationsPluginAction]: (req) => service.pluginAction(req),
    [CH.customizationsInstallSkillsSh]: (req) => service.installSkillsSh(req),
    [CH.customizationsRemoveLocalSkill]: (req) => service.removeLocalSkill(req),
    [CH.customizationsSkillshareAction]: (req) => service.skillshareAction(req),
    [CH.setCustomizationsSources]: (sources) => service.setSources(sources),
  };
}

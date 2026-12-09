// GitHub MCP Registry client (#1641).
// Queries https://api.mcp.github.com/v0.1/servers via customizationsHttpGet
// and maps remote + package transports into GitHubMcpPage.
import { isObject } from "./guards";
import {
  customizationsHttpGet,
  type CustomizationsHttpFetch,
} from "./customizations-http";
import {
  deriveDefaultServerKey,
  type CustomizationsBrowseGithubMcpRequest,
  type GitHubMcpPage,
  type GitHubMcpServerItem,
  type GitHubMcpTransportOption,
  type McpFieldSchema,
} from "./customizations-types";

const GITHUB_MCP_BASE = "https://api.mcp.github.com/v0.1/servers";
const GITHUB_MCP_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_LIMIT = 24;

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseFieldList(raw: unknown, kind: "header" | "env"): McpFieldSchema[] {
  if (!Array.isArray(raw)) return [];
  const out: McpFieldSchema[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const name = str(item.name);
    if (!name) continue;
    out.push({
      kind,
      name,
      description: str(item.description),
      isSecret: item.isSecret === true || item.is_secret === true,
      required: item.isRequired === true || item.required === true,
    });
  }
  return out;
}

function mapRemoteTransport(raw: Record<string, unknown>, index: number): GitHubMcpTransportOption | null {
  const rawType = (str(raw.type) ?? str(raw.transportType) ?? "").toLowerCase();
  const url = str(raw.url);
  if (!url) return null;

  let transport: "http" | "sse";
  let label: string;
  let badge: string;
  if (rawType === "sse") {
    transport = "sse";
    label = "Remote (SSE)";
    badge = "SSE";
  } else if (rawType === "streamable-http" || rawType === "http" || rawType === "") {
    transport = "http";
    label = "Remote (HTTP)";
    badge = "HTTP";
  } else {
    return null;
  }

  const fields = parseFieldList(raw.headers, "header");
  return {
    id: `remote-${index}-${transport}`,
    label,
    badge,
    transport,
    url,
    oauthLikely: fields.length === 0 ? true : undefined,
    fields,
  };
}

function mapPackageTransport(
  raw: Record<string, unknown>,
  index: number,
): { option: GitHubMcpTransportOption | null; unsupportedType: string | null } {
  const registryType = (str(raw.registryType) ?? str(raw.registry_type) ?? str(raw.registry_name) ?? "").toLowerCase();
  const identifier = str(raw.identifier) ?? str(raw.name);
  if (!registryType || !identifier) {
    return { option: null, unsupportedType: registryType || null };
  }

  const version = str(raw.version);
  const fields = parseFieldList(raw.environmentVariables ?? raw.environment_variables, "env");

  if (registryType === "npm") {
    const pkgSpec = version ? `${identifier}@${version}` : identifier;
    return {
      option: {
        id: `pkg-${index}-npm`,
        label: "Local (npx)",
        badge: "npm",
        transport: "stdio",
        command: "npx",
        args: ["-y", pkgSpec],
        fields,
      },
      unsupportedType: null,
    };
  }

  if (registryType === "pypi") {
    return {
      option: {
        id: `pkg-${index}-pypi`,
        label: "Local (uvx)",
        badge: "PyPI",
        transport: "stdio",
        command: "uvx",
        args: [identifier],
        fields,
      },
      unsupportedType: null,
    };
  }

  if (registryType === "oci") {
    return {
      option: {
        id: `pkg-${index}-oci`,
        label: "Local (Docker)",
        badge: "Docker",
        transport: "stdio",
        command: "docker",
        args: ["run", "-i", "--rm", identifier],
        requiresDocker: true,
        fields,
      },
      unsupportedType: null,
    };
  }

  return { option: null, unsupportedType: registryType };
}

function extractGitHubRepoOwner(repoUrl: string | null): string | null {
  if (!repoUrl) return null;
  const match = repoUrl.match(/github\.com\/([^/\s#?]+)\/[^/\s#?]+/i);
  return match?.[1] ? match[1].trim() : null;
}

function parseServerEntry(entry: unknown): GitHubMcpServerItem | null {
  if (!isObject(entry)) return null;
  // v0.1 entries may wrap `{ server: {...}, _meta: {...} }` or be flat.
  const server = isObject(entry.server) ? entry.server : entry;
  const serverMeta = isObject(server._meta) ? server._meta : null;
  const entryMeta = isObject(entry._meta) ? entry._meta : null;
  const meta = entryMeta ?? serverMeta;
  const publisherProvided =
    (serverMeta && isObject(serverMeta["io.modelcontextprotocol.registry/publisher-provided"])
      ? serverMeta["io.modelcontextprotocol.registry/publisher-provided"]
      : null) ??
    (entryMeta && isObject(entryMeta["io.modelcontextprotocol.registry/publisher-provided"])
      ? entryMeta["io.modelcontextprotocol.registry/publisher-provided"]
      : null);
  const pubGh =
    publisherProvided && isObject(publisherProvided.github) ? publisherProvided.github : null;
  const ghMeta = meta && isObject(meta["io.modelcontextprotocol.registry/official"])
    ? meta["io.modelcontextprotocol.registry/official"]
    : meta && isObject(meta["com.github.mcp/repository"])
      ? meta["com.github.mcp/repository"]
      : meta;

  const id = str(server.name) ?? str(server.id);
  if (!id) return null;

  const title = str(server.title) ?? str(pubGh?.displayName) ?? deriveDefaultServerKey(id);
  const description = str(server.description) ?? "";
  const version = str(server.version);
  const repoObj = isObject(server.repository) ? server.repository : null;
  const repo = str(repoObj?.url) ?? str(server.repositoryUrl);
  const homepage = str(server.websiteUrl) ?? str(server.homepage) ?? repo;

  const stars = num(pubGh?.stargazerCount ?? ghMeta?.stars ?? server.stars, 0);
  const isOrg =
    pubGh?.isInOrganization === true || ghMeta?.isOrg === true || server.isOrg === true;
  const license = str(pubGh?.license) ?? str(ghMeta?.license) ?? str(server.license);
  const nameWithOwner = str(pubGh?.nameWithOwner);
  const owner =
    (nameWithOwner && nameWithOwner.includes("/") ? str(nameWithOwner.split("/")[0]) : null) ??
    extractGitHubRepoOwner(repo);
  const language = str(pubGh?.primaryLanguage);
  const remoteOptions: GitHubMcpTransportOption[] = [];
  if (Array.isArray(server.remotes)) {
    server.remotes.forEach((rawRemote, idx) => {
      if (!isObject(rawRemote)) return;
      const mapped = mapRemoteTransport(rawRemote, idx);
      if (mapped) remoteOptions.push(mapped);
    });
  }

  const stdioOptions: GitHubMcpTransportOption[] = [];
  const unsupportedTypes = new Set<string>();
  if (Array.isArray(server.packages)) {
    server.packages.forEach((rawPkg, idx) => {
      if (!isObject(rawPkg)) return;
      const { option, unsupportedType } = mapPackageTransport(rawPkg, idx);
      if (option) stdioOptions.push(option);
      else if (unsupportedType) unsupportedTypes.add(unsupportedType);
    });
  }

  const unsupportedPackageNote =
    unsupportedTypes.size > 0
      ? `Unsupported package format(s): ${Array.from(unsupportedTypes).sort().join(", ")}`
      : null;

  return {
    id,
    serverKey: deriveDefaultServerKey(id),
    title,
    description,
    version,
    repo,
    homepage,
    stars,
    isOrg,
    license,
    owner,
    language,
    transports: [...remoteOptions, ...stdioOptions],
    unsupportedPackageNote,
  };
}

/**
 * Fetches one page of servers from the GitHub MCP Registry.
 */
export async function fetchGitHubMcpPage(
  req: CustomizationsBrowseGithubMcpRequest = {},
  fetchImpl?: CustomizationsHttpFetch,
  now?: () => number,
): Promise<GitHubMcpPage> {
  const rawLimit = typeof req.limit === "number" && Number.isFinite(req.limit)
    ? Math.trunc(req.limit)
    : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(50, rawLimit));

  const url = new URL(GITHUB_MCP_BASE);
  url.searchParams.set("limit", String(limit));
  if (req.cursor && req.cursor.trim().length > 0) {
    url.searchParams.set("cursor", req.cursor.trim());
  }
  if (req.search && req.search.trim().length > 0) {
    url.searchParams.set("search", req.search.trim());
  }

  const res = await customizationsHttpGet(url.toString(), {
    maxBytes: GITHUB_MCP_MAX_BYTES,
    headers: { Accept: "application/json" },
    fetchImpl,
    now,
  });
  if (!res.ok) {
    throw new Error(res.message);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    throw new Error("GitHub MCP Registry returned invalid JSON");
  }
  if (!isObject(parsed)) {
    throw new Error("GitHub MCP Registry returned an unexpected response shape");
  }

  const rawServers = Array.isArray(parsed.servers) ? parsed.servers : [];
  const servers: GitHubMcpServerItem[] = [];
  for (const item of rawServers) {
    const mapped = parseServerEntry(item);
    if (mapped) servers.push(mapped);
  }

  const metadata = isObject(parsed.metadata) ? parsed.metadata : null;
  const nextCursor = str(metadata?.nextCursor ?? metadata?.next_cursor);
  const total =
    typeof metadata?.total === "number" && Number.isFinite(metadata.total)
      ? metadata.total
      : typeof metadata?.count === "number" && Number.isFinite(metadata.count)
        ? metadata.count
        : null;

  return { servers, nextCursor, total };
}

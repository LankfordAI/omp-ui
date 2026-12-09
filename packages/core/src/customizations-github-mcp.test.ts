import { describe, expect, it, vi } from "vitest";
import { fetchGitHubMcpPage } from "./customizations-github-mcp";
import type { CustomizationsHttpFetch, CustomizationsHttpResponse } from "./customizations-http";

function jsonResponse(body: unknown, status = 200): CustomizationsHttpResponse {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true as const, value: undefined };
          sent = true;
          return { done: false as const, value: bytes };
        },
        cancel: async () => {},
      }) as unknown as ReadableStreamDefaultReader<Uint8Array>,
    },
  };
}

describe("fetchGitHubMcpPage", () => {
  it("maps remotes before stdio packages, flags oauthLikely and docker, and notes unsupported packages", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      jsonResponse({
        servers: [
          {
            server: {
              name: "io.github.upstash/context7",
              title: "Context7",
              description: "Up-to-date docs for LLMs",
              version: "1.2.3",
              repository: { url: "https://github.com/upstash/context7" },
              remotes: [
                {
                  type: "streamable-http",
                  url: "https://mcp.context7.com/mcp",
                  headers: [],
                },
                {
                  type: "sse",
                  url: "https://mcp.context7.com/sse",
                  headers: [
                    { name: "Authorization", description: "Bearer token", isSecret: true, isRequired: true },
                  ],
                },
              ],
              packages: [
                {
                  registryType: "npm",
                  identifier: "@upstash/context7-mcp",
                  version: "1.0.0",
                  environmentVariables: [
                    { name: "API_KEY", description: "Key", isSecret: true, isRequired: false },
                  ],
                },
                {
                  registryType: "pypi",
                  identifier: "context7-mcp",
                },
                {
                  registryType: "oci",
                  identifier: "ghcr.io/upstash/context7:latest",
                },
                {
                  registryType: "mcpb",
                  identifier: "context7.mcpb",
                },
              ],
            },
          },
        ],
        metadata: { nextCursor: "cur-2", total: 100 },
      }),
    );

    const page = await fetchGitHubMcpPage({ search: "context7", limit: 99 }, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const calledUrl = new URL(fetchImpl.mock.calls[0]![0]);
    expect(calledUrl.searchParams.get("limit")).toBe("50");
    expect(calledUrl.searchParams.get("search")).toBe("context7");

    expect(page.nextCursor).toBe("cur-2");
    expect(page.total).toBe(100);
    expect(page.servers).toHaveLength(1);

    const server = page.servers[0]!;
    expect(server.serverKey).toBe("context7");
    expect(server.unsupportedPackageNote).toContain("mcpb");
    expect(server.transports.map((t) => t.transport)).toEqual(["http", "sse", "stdio", "stdio", "stdio"]);
    expect(server.transports[0]!.oauthLikely).toBe(true);
    expect(server.transports[1]!.oauthLikely).toBeUndefined();
    expect(server.transports[1]!.fields[0]).toEqual({
      kind: "header",
      name: "Authorization",
      description: "Bearer token",
      isSecret: true,
      required: true,
    });
    expect(server.transports[2]!.command).toBe("npx");
    expect(server.transports[2]!.args).toEqual(["-y", "@upstash/context7-mcp@1.0.0"]);
    expect(server.transports[3]!.command).toBe("uvx");
    expect(server.transports[3]!.args).toEqual(["context7-mcp"]);
    expect(server.transports[4]!.command).toBe("docker");
    expect(server.transports[4]!.requiresDocker).toBe(true);
  });

  it("extracts nested publisher-provided github metadata from v0.1 responses", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      jsonResponse({
        servers: [
          {
            server: {
              name: "io.github.microsoft/markitdown-mcp",
              description: "Convert files to Markdown",
              version: "0.1.2",
              repository: { url: "https://github.com/microsoft/markitdown" },
              _meta: {
                "io.modelcontextprotocol.registry/publisher-provided": {
                  github: {
                    displayName: "Markitdown",
                    nameWithOwner: "microsoft/markitdown",
                    stargazerCount: 200412,
                    isInOrganization: true,
                    primaryLanguage: "Python",
                    license: "MIT",
                  },
                },
              },
              packages: [
                {
                  registryType: "pypi",
                  identifier: "markitdown-mcp",
                },
              ],
            },
            _meta: {
              "io.modelcontextprotocol.registry/official": {
                status: "active",
              },
            },
          },
        ],
        metadata: { nextCursor: null, count: 1 },
      }),
    );

    const page = await fetchGitHubMcpPage({}, fetchImpl);
    expect(page.servers).toHaveLength(1);
    const server = page.servers[0]!;
    expect(server.title).toBe("Markitdown");
    expect(server.stars).toBe(200412);
    expect(server.isOrg).toBe(true);
    expect(server.license).toBe("MIT");
    expect(server.owner).toBe("microsoft");
    expect(server.language).toBe("Python");
    expect(server.serverKey).toBe("markitdown-mcp");
  });
});

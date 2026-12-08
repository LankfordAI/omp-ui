import { describe, expect, it, vi } from "vitest";
import {
  CUSTOMIZATIONS_ALLOWED_HOSTS,
  customizationsHttpGet,
  type CustomizationsHttpFetch,
  type CustomizationsHttpResponse,
} from "./customizations-http";

function makeStreamResponse(
  chunks: Uint8Array[],
  opts: { status?: number; headers?: Record<string, string> } = {},
): CustomizationsHttpResponse {
  const status = opts.status ?? 200;
  const headerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    headerMap.set(k.toLowerCase(), v);
  }
  let index = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headerMap.get(name.toLowerCase()) ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) return { done: true as const, value: undefined };
          return { done: false as const, value: chunks[index++]! };
        },
        cancel: async () => {},
      }) as unknown as ReadableStreamDefaultReader<Uint8Array>,
    },
  };
}

describe("customizationsHttpGet", () => {
  it("allows only HTTPS on the four fixed hosts", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>();
    const badUrls = [
      "http://api.github.com/repos/a/b",
      "https://evil.example.com/data",
      "https://api.github.com:8443/repos/a/b",
      "https://user:pass@api.github.com/repos/a/b",
      "not-a-url",
    ];
    for (const url of badUrls) {
      const res = await customizationsHttpGet(url, { maxBytes: 1024, fetchImpl });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("disallowed-url");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(CUSTOMIZATIONS_ALLOWED_HOSTS.size).toBe(4);
  });

  it("forces GET, redirect error, User-Agent, and strips Authorization/Cookie", async () => {
    const payload = new TextEncoder().encode('{"ok":true}');
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () => makeStreamResponse([payload]));

    const res = await customizationsHttpGet("https://api.mcp.github.com/v0.1/servers", {
      maxBytes: 1024,
      headers: {
        Authorization: "Bearer secret",
        Cookie: "session=abc",
        Accept: "application/json",
        "User-Agent": "spoofed",
      },
      fetchImpl,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(new TextDecoder().decode(res.bytes)).toBe('{"ok":true}');
    }
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.headers["User-Agent"]).toBe("omp-ui");
    expect(init.headers["Accept"]).toBe("application/json");
    expect(init.headers["Authorization"]).toBeUndefined();
    expect(init.headers["Cookie"]).toBeUndefined();
  });

  it("rejects responses whose Content-Length exceeds maxBytes", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      makeStreamResponse([new Uint8Array(10)], { headers: { "content-length": "5000" } }),
    );
    const res = await customizationsHttpGet("https://skills.sh/api/search?q=test", {
      maxBytes: 100,
      fetchImpl,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("too-large");
  });

  it("aborts streaming when received bytes exceed maxBytes", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      makeStreamResponse([new Uint8Array(60), new Uint8Array(60)]),
    );
    const res = await customizationsHttpGet("https://raw.githubusercontent.com/a/b/c/SKILL.md", {
      maxBytes: 100,
      fetchImpl,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("too-large");
  });

  it("formats GitHub rate-limit 403/429 responses into retry minutes", async () => {
    const nowMs = 1_700_000_000_000;
    const resetSec = Math.floor(nowMs / 1000) + 180; // 3 minutes later
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      makeStreamResponse([], {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetSec),
        },
      }),
    );
    const res = await customizationsHttpGet("https://api.github.com/repos/a/b/commits/HEAD", {
      maxBytes: 1024,
      fetchImpl,
      now: () => nowMs,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("rate-limit");
      expect(res.message).toContain("3 minutes");
    }
  });

  it("reports redirect errors distinctly", async () => {
    const err = new TypeError("fetch failed");
    (err as TypeError & { cause?: unknown }).cause = new Error("unexpected redirect");
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () => {
      throw err;
    });
    const res = await customizationsHttpGet("https://api.github.com/repos/a/b/commits/HEAD", {
      maxBytes: 1024,
      fetchImpl,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("redirect");
  });
});

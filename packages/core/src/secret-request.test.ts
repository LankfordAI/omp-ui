import { describe, expect, it } from "vitest";
import {
  DENIED_SECRET_ENV_VARS,
  SECRET_EXEC_DEFAULT_TIMEOUT_MS,
  SECRET_EXEC_MAX_TIMEOUT_MS,
  SECRET_HTTP_BODY_MAX_BYTES,
  SECRET_HTTP_DEFAULT_TIMEOUT_MS,
  SECRET_HTTP_MAX_TIMEOUT_MS,
  detectCredentialPersistWarning,
  isDeniedSecretEnvVar,
  parseSecretExecArgs,
  parseSecretHttpArgs,
} from "./secret-request";

describe("parseSecretExecArgs", () => {
  it("parses valid stdin string, stdin object, and env delivery", () => {
    const stdinStr = parseSecretExecArgs({
      name: "sudo-pass",
      reason: "  restart nginx  ",
      argv: ["sudo", "-S", "-k", "systemctl", "restart", "nginx"],
      deliver: "stdin",
    });
    expect(stdinStr).toEqual({
      ok: true,
      value: {
        name: "sudo-pass",
        reason: "restart nginx",
        argv: ["sudo", "-S", "-k", "systemctl", "restart", "nginx"],
        cwd: null,
        deliver: { kind: "stdin", appendNewline: true },
        timeoutMs: SECRET_EXEC_DEFAULT_TIMEOUT_MS,
      },
    });

    const stdinNoNl = parseSecretExecArgs({
      name: "raw_key:1",
      argv: ["/usr/bin/tool", "--stdin"],
      cwd: "subdir",
      deliver: { stdin: true, appendNewline: false },
      timeoutMs: 999_999,
    });
    expect(stdinNoNl).toEqual({
      ok: true,
      value: {
        name: "raw_key:1",
        reason: null,
        argv: ["/usr/bin/tool", "--stdin"],
        cwd: "subdir",
        deliver: { kind: "stdin", appendNewline: false },
        timeoutMs: SECRET_EXEC_MAX_TIMEOUT_MS,
      },
    });

    const envRes = parseSecretExecArgs({
      name: "deploy.token",
      argv: ["my-cli", "deploy"],
      deliver: { env: "DEPLOY_API_TOKEN" },
      timeoutMs: 10,
    });
    expect(envRes).toEqual({
      ok: true,
      value: {
        name: "deploy.token",
        reason: null,
        argv: ["my-cli", "deploy"],
        cwd: null,
        deliver: { kind: "env", envVar: "DEPLOY_API_TOKEN" },
        timeoutMs: 100,
      },
    });
  });

  it("rejects inline secret/value/password properties", () => {
    for (const key of ["secret", "value", "password", "token"]) {
      const res = parseSecretExecArgs({
        name: "tok",
        argv: ["echo", "ok"],
        deliver: "stdin",
        [key]: "hunter2",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toContain("never be passed as tool arguments");
    }
  });

  it("rejects invalid names, empty argv, NUL bytes, and invalid deliver shapes", () => {
    expect(parseSecretExecArgs({ name: "bad name", argv: ["id"], deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "-leading", argv: ["id"], deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: [], deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: ["   "], deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: ["cmd", "a\0b"], deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: ["cmd"], cwd: "a\0b", deliver: "stdin" }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: ["cmd"], deliver: { stdin: false } }).ok).toBe(false);
    expect(parseSecretExecArgs({ name: "ok", argv: ["cmd"], deliver: { env: "lower_case" } }).ok).toBe(false);
  });

  it("does not allow explicit delivery under an owner-only name", () => {
    expect(parseSecretExecArgs({ name: "tok", argv: ["my-cli"], deliver: { env: "OMP_UI_AGENT_KEY_DEPLOY" } }).ok).toBe(false);
  });

  it("refuses DENIED_SECRET_ENV_VARS and LD_/DYLD_ prefixes", () => {
    for (const envVar of DENIED_SECRET_ENV_VARS) {
      expect(isDeniedSecretEnvVar(envVar), envVar).toBe(true);
      const res = parseSecretExecArgs({
        name: "tok",
        argv: ["my-cli"],
        deliver: { env: envVar },
      });
      expect(res.ok, envVar).toBe(false);
    }
    for (const prefixed of ["LD_CUSTOM_HOOK", "DYLD_FORCE_FLAT_NAMESPACE", "ld_foo", "dyld_bar"]) {
      expect(isDeniedSecretEnvVar(prefixed), prefixed).toBe(true);
    }
    expect(
      parseSecretExecArgs({
        name: "tok",
        argv: ["my-cli"],
        deliver: { env: "LD_CUSTOM_HOOK" },
      }).ok,
    ).toBe(false);
    expect(
      parseSecretExecArgs({
        name: "tok",
        argv: ["my-cli"],
        deliver: { env: "DYLD_SOMETHING" },
      }).ok,
    ).toBe(false);
  });
});

describe("parseSecretHttpArgs", () => {
  it("parses valid HTTPS requests with header injection and clamps timeout", () => {
    const res = parseSecretHttpArgs({
      name: "stripe-key",
      reason: "check account",
      method: "post",
      url: "https://api.example.com:8443/v1/items?limit=10",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      inject: { header: "Authorization", prefix: "Bearer " },
      body: '{"ok":true}',
      timeoutMs: 999_999,
    });
    expect(res).toEqual({
      ok: true,
      value: {
        name: "stripe-key",
        reason: "check account",
        method: "POST",
        url: "https://api.example.com:8443/v1/items?limit=10",
        origin: "https://api.example.com:8443",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        inject: { header: "Authorization", prefix: "Bearer " },
        body: '{"ok":true}',
        timeoutMs: SECRET_HTTP_MAX_TIMEOUT_MS,
      },
    });

    const getRes = parseSecretHttpArgs({
      name: "api-key",
      method: "GET",
      url: "https://api.example.com/status",
      inject: { header: "X-API-Key" },
    });
    expect(getRes).toEqual({
      ok: true,
      value: {
        name: "api-key",
        reason: null,
        method: "GET",
        url: "https://api.example.com/status",
        origin: "https://api.example.com",
        headers: {},
        inject: { header: "X-API-Key", prefix: "" },
        body: null,
        timeoutMs: SECRET_HTTP_DEFAULT_TIMEOUT_MS,
      },
    });
  });

  it("rejects non-HTTPS URLs and embedded userinfo", () => {
    for (const url of [
      "http://api.example.com/v1",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "https://user:pass@api.example.com/v1",
      "https://user@api.example.com/v1",
      "https://@api.example.com/v1",
    ]) {
      const res = parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url,
        inject: { header: "Authorization", prefix: "Bearer " },
      });
      expect(res.ok, url).toBe(false);
    }
  });

  it("rejects inline secret properties, header collisions, restricted headers, CRLF, and oversized bodies", () => {
    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url: "https://api.example.com/v1",
        inject: { header: "Authorization", prefix: "Bearer " },
        secret: "leaked",
      }).ok,
    ).toBe(false);

    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url: "https://api.example.com/v1",
        headers: { authorization: "Bearer nope" },
        inject: { header: "Authorization", prefix: "Bearer " },
      }).ok,
    ).toBe(false);

    for (const badHeader of ["Host", "Content-Length", "Transfer-Encoding", "Connection", "Upgrade"]) {
      expect(
        parseSecretHttpArgs({
          name: "tok",
          method: "GET",
          url: "https://api.example.com/v1",
          inject: { header: badHeader },
        }).ok,
        badHeader,
      ).toBe(false);
    }

    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url: "https://api.example.com/v1",
        headers: { "X-Test": "ok\r\nX-Injected: 1" },
        inject: { header: "X-API-Key" },
      }).ok,
    ).toBe(false);

    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url: "https://api.example.com/v1",
        inject: { header: "X-API-Key", prefix: "bad\n" },
      }).ok,
    ).toBe(false);

    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "GET",
        url: "https://api.example.com/v1",
        inject: { header: "X-API-Key" },
        body: "nope",
      }).ok,
    ).toBe(false);

    expect(
      parseSecretHttpArgs({
        name: "tok",
        method: "POST",
        url: "https://api.example.com/v1",
        inject: { header: "X-API-Key" },
        body: "a".repeat(SECRET_HTTP_BODY_MAX_BYTES + 1),
      }).ok,
    ).toBe(false);
  });
});

describe("detectCredentialPersistWarning", () => {
  it("flags docker/podman login, npm login, gh auth login, and sudo", () => {
    expect(detectCredentialPersistWarning(["docker", "login", "ghcr.io", "-u", "me", "--password-stdin"])).toContain("docker login");
    expect(detectCredentialPersistWarning(["/usr/bin/podman", "login", "quay.io"])).toContain("podman login");
    expect(detectCredentialPersistWarning(["npm", "login"])).toContain("npm login");
    expect(detectCredentialPersistWarning(["gh", "auth", "login", "--with-token"])).toContain("gh auth login");
    expect(detectCredentialPersistWarning(["sudo", "-S", "systemctl", "restart", "foo"])).toContain("sudo -S -k");
    expect(detectCredentialPersistWarning(["sudo", "-S", "-k", "id"])).toContain("sudo");
    expect(detectCredentialPersistWarning(["curl", "https://example.com"])).toBeNull();
  });
});

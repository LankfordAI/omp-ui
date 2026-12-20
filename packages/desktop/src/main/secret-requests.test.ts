import * as os from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { SecretRequestDecision, SecretRequestPrompt } from "@omp-ui/core";
import type { CardOutcome } from "./card-request-gate";
import type { HostCallControl } from "./host-bridge";
import { SecretRequestService } from "./secret-requests";
import { SessionSecretStore } from "./session-secret-store";

function makeControl(): HostCallControl & { suspended: number; rearmed: number[] } {
  const ac = new AbortController();
  const rearmed: number[] = [];
  let suspended = 0;
  return {
    signal: ac.signal,
    get suspended() {
      return suspended;
    },
    rearmed,
    suspendWatchdog() {
      suspended += 1;
    },
    rearmWatchdog(ms: number) {
      rearmed.push(ms);
    },
  };
}

describe("SecretRequestService (ADR-0105)", () => {
  it("fails closed when tab is ineligible without raising a card", async () => {
    const store = new SessionSecretStore();
    const ask = vi.fn();
    const svc = new SecretRequestService({
      eligibility: () => "session secrets are disabled in Plan mode",
      sessionCwd: () => os.tmpdir(),
      store,
      ask,
      broadcast: async () => {},
    });
    const res = await svc.exec(
      "tab-1",
      { name: "tok", reason: null, argv: ["echo", "ok"], cwd: null, deliver: { kind: "stdin", appendNewline: true }, timeoutMs: 5_000 },
      makeControl(),
    );
    expect(res).toEqual({ ok: false, error: "session secrets are disabled in Plan mode" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("supports one-shot entry (not kept) and zeroes transient buffer after execution", async () => {
    const store = new SessionSecretStore();
    let seenBuf: Buffer | null = null;
    const svc = new SecretRequestService({
      eligibility: () => null,
      sessionCwd: () => os.tmpdir(),
      store,
      ask: async (): Promise<CardOutcome<SecretRequestDecision>> => ({
        kind: "allow-new",
        secret: "one-shot-secret",
        keep: false,
      }),
      broadcast: async () => {},
      execRunner: async (_args, buf) => {
        seenBuf = buf;
        expect(buf.toString("utf8")).toBe("one-shot-secret");
        return { ok: true, exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: "ok", stderr: "" };
      },
    });
    const control = makeControl();
    const res = await svc.exec(
      "tab-1",
      { name: "tok", reason: "run once", argv: ["echo", "ok"], cwd: null, deliver: { kind: "stdin", appendNewline: true }, timeoutMs: 5_000 },
      control,
    );
    expect(res).toEqual({ ok: true, text: "exit code: 0\nstdout:\nok" });
    expect(control.suspended).toBe(1);
    expect(control.rearmed).toEqual([20_000]);
    expect(store.has("tab-1", "tok")).toBe(false);
    expect(seenBuf!.every((b) => b === 0)).toBe(true);
  });

  it("enforces origin pinning on secret_http and skips the card when kept", async () => {
    const store = new SessionSecretStore();
    const prompts: SecretRequestPrompt[] = [];
    const broadcast = vi.fn(async () => {});
    const svc = new SecretRequestService({
      eligibility: () => null,
      sessionCwd: () => os.tmpdir(),
      store,
      ask: async (_tabId, prompt): Promise<CardOutcome<SecretRequestDecision>> => {
        prompts.push(prompt);
        return {
          kind: "allow-new",
          secret: "api-secret-xyz",
          keep: true,
        };
      },
      broadcast,
      httpRunner: async (_args, buf) => {
        expect(buf.toString("utf8")).toBe("api-secret-xyz");
        return { ok: true, status: 200, statusText: "OK", headers: {}, body: "done", truncated: false };
      },
    });

    // 1. First request prompts, pins to https://api.example.com with alwaysUse.
    const first = await svc.http(
      "tab-1",
      {
        name: "api",
        reason: null,
        method: "GET",
        url: "https://api.example.com/v1/me",
        origin: "https://api.example.com",
        headers: {},
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      makeControl(),
    );
    expect(first.ok).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.held).toBe(false);

    // 2. Second request to same origin skips card via alwaysUse fast path.
    const second = await svc.http(
      "tab-1",
      {
        name: "api",
        reason: null,
        method: "GET",
        url: "https://api.example.com/v1/items",
        origin: "https://api.example.com",
        headers: {},
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      makeControl(),
    );
    expect(second.ok).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(store.peek("tab-1", "api")?.useCount).toBe(2);

    // 3. Request to a different origin with the same secret name is refused.
    const crossOrigin = await svc.http(
      "tab-1",
      {
        name: "api",
        reason: null,
        method: "GET",
        url: "https://evil.example.com/steal",
        origin: "https://evil.example.com",
        headers: {},
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      makeControl(),
    );
    expect(crossOrigin.ok).toBe(false);
    if (!crossOrigin.ok) expect(crossOrigin.error).toContain("pinned to https://api.example.com");
    expect(prompts).toHaveLength(1);
  });

  it("fails safely if the user revokes a held secret while its reuse card is open", async () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "deploy", "held-secret-123");
    const execRunner = vi.fn();
    const svc = new SecretRequestService({
      eligibility: () => null,
      sessionCwd: () => os.tmpdir(),
      store,
      ask: async (): Promise<CardOutcome<SecretRequestDecision>> => {
        store.revoke("tab-1", "deploy");
        return { kind: "allow-held" };
      },
      broadcast: async () => {},
      execRunner,
    });
    const res = await svc.exec(
      "tab-1",
      { name: "deploy", reason: null, argv: ["echo", "ok"], cwd: null, deliver: { kind: "stdin", appendNewline: true }, timeoutMs: 5_000 },
      makeControl(),
    );
    expect(res).toEqual({ ok: false, error: 'secret "deploy" was revoked before execution' });
    expect(execRunner).not.toHaveBeenCalled();
  });

  it("exec fast path: alwaysUse skips card", async () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "deploy", "deploy-secret", { alwaysUse: true });
    const ask = vi.fn();
    const svc = new SecretRequestService({
      eligibility: () => null, sessionCwd: () => os.tmpdir(), store, ask,
      broadcast: async () => {},
      execRunner: async (_args, buf) => { expect(buf.toString("utf8")).toBe("deploy-secret"); return { ok: true, exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: "ok", stderr: "" }; },
    });
    const args: Parameters<typeof svc.exec>[1] = { name: "deploy", reason: null, argv: ["echo", "ok"], cwd: null, deliver: { kind: "stdin", appendNewline: true }, timeoutMs: 5_000 };
    expect((await svc.exec("tab-1", args, makeControl())).ok).toBe(true);
    expect((await svc.exec("tab-1", args, makeControl())).ok).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(store.peek("tab-1", "deploy")?.useCount).toBe(2);
  });

  it("exec fast path does not fire for origin-pinned secrets", async () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "api", "api-secret", { pinnedOrigin: "https://api.example.com", alwaysUse: true });
    const prompts: SecretRequestPrompt[] = [];
    const svc = new SecretRequestService({
      eligibility: () => null, sessionCwd: () => os.tmpdir(), store,
      ask: async (_t, prompt): Promise<CardOutcome<SecretRequestDecision>> => { prompts.push(prompt); return { kind: "allow-held" }; },
      broadcast: async () => {},
      execRunner: async (_a, buf) => { expect(buf.toString("utf8")).toBe("api-secret"); return { ok: true, exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: "ok", stderr: "" }; },
    });
    const res = await svc.exec("tab-1", { name: "api", reason: null, argv: ["echo", "ok"], cwd: null, deliver: { kind: "stdin", appendNewline: true }, timeoutMs: 5_000 }, makeControl());
    expect(res.ok).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.held).toBe(true);
  });

  it("HTTP first-use pinning: unpinned alwaysUse shows one held card then fast-paths", async () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "api", "api-secret", { alwaysUse: true });
    const prompts: SecretRequestPrompt[] = [];
    const svc = new SecretRequestService({
      eligibility: () => null, sessionCwd: () => os.tmpdir(), store,
      ask: async (_t, prompt): Promise<CardOutcome<SecretRequestDecision>> => { prompts.push(prompt); return { kind: "allow-held" }; },
      broadcast: async () => {},
      httpRunner: async (_a, buf) => { expect(buf.toString("utf8")).toBe("api-secret"); return { ok: true, status: 200, statusText: "OK", headers: {}, body: "done", truncated: false }; },
    });
    const mk = (origin: string): Parameters<typeof svc.http>[1] => ({ name: "api", reason: null, method: "GET", url: origin + "/v1/me", origin, headers: {}, inject: { header: "Authorization", prefix: "Bearer " }, body: null, timeoutMs: 10_000 });
    expect((await svc.http("tab-1", mk("https://api.example.com"), makeControl())).ok).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.held).toBe(true);
    expect((await svc.http("tab-1", mk("https://api.example.com"), makeControl())).ok).toBe(true);
    expect(prompts).toHaveLength(1);
    const refused = await svc.http("tab-1", mk("https://evil.example.com"), makeControl());
    expect(refused.ok).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { SECRET_MAX_HELD_PER_TAB } from "@omp-ui/core";
import { SessionSecretStore } from "./session-secret-store";

describe("SessionSecretStore (ADR-0105)", () => {
  it("isolates secrets strictly by tabId and preserves exact whitespace", () => {
    const store = new SessionSecretStore();
    const raw = "  lead-and-trail \t ";
    expect(store.set("tab-a", "deploy-key", raw)).toEqual({ ok: true });

    expect(store.has("tab-a", "deploy-key")).toBe(true);
    expect(store.has("tab-b", "deploy-key")).toBe(false);
    expect(store.peek("tab-b", "deploy-key")).toBeNull();
    expect(store.get("tab-b", "deploy-key")).toBeNull();

    const acquired = store.get("tab-a", "deploy-key");
    expect(acquired).not.toBeNull();
    expect(acquired!.value.toString("utf8")).toBe(raw);
    acquired!.value.fill(0);

    // Caller zeroing its copy must not corrupt the stored secret.
    const second = store.get("tab-a", "deploy-key");
    expect(second!.value.toString("utf8")).toBe(raw);
    expect(store.peek("tab-a", "deploy-key")?.useCount).toBe(2);
    second!.value.fill(0);
  });

  it("zeroes buffers in place on overwrite, revoke, clearTab, and disposeAll", () => {
    const store = new SessionSecretStore();
    const buf1 = Buffer.from("first-secret-value");
    const buf2 = Buffer.from("second-secret-value");
    const buf3 = Buffer.from("third-secret-value");
    const buf4 = Buffer.from("fourth-secret-value");

    expect(store.set("tab-1", "k1", buf1)).toEqual({ ok: true });
    // Overwriting k1 zeroes buf1.
    expect(store.set("tab-1", "k1", buf2)).toEqual({ ok: true });
    expect(buf1.every((b) => b === 0)).toBe(true);

    // Revoking k1 zeroes buf2.
    expect(store.revoke("tab-1", "k1")).toBe(true);
    expect(buf2.every((b) => b === 0)).toBe(true);
    expect(store.revoke("tab-1", "k1")).toBe(false);

    // clearTab zeroes only that tab's buffers.
    expect(store.set("tab-1", "k3", buf3)).toEqual({ ok: true });
    expect(store.set("tab-2", "k4", buf4)).toEqual({ ok: true });
    expect(store.clearTab("tab-1")).toBe(1);
    expect(buf3.every((b) => b === 0)).toBe(true);
    expect(buf4.every((b) => b === 0)).toBe(false);

    // disposeAll zeroes remaining buffers across every tab.
    expect(store.disposeAll()).toBe(1);
    expect(buf4.every((b) => b === 0)).toBe(true);
    expect(store.summaries("tab-2")).toEqual([]);
  });

  it("enforces SECRET_MAX_HELD_PER_TAB and rejects empty secrets", () => {
    const store = new SessionSecretStore();
    expect(store.set("tab-1", "empty", "")).toEqual({
      ok: false,
      reason: "secret value must not be empty",
    });

    for (let i = 0; i < SECRET_MAX_HELD_PER_TAB; i++) {
      expect(store.set("tab-1", `key-${i}`, `val-${i}-secret`).ok).toBe(true);
    }
    const over = store.set("tab-1", "key-overflow", "overflow-secret");
    expect(over.ok).toBe(false);

    // Updating an existing name still succeeds at capacity.
    expect(store.set("tab-1", "key-0", "updated-secret")).toEqual({ ok: true });
  });

  it("keeps alwaysUse when set without a pinnedOrigin and defaults to false", () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "exec-key", "secret", { alwaysUse: true });
    store.set("tab-1", "plain", "secret");
    expect(store.peek("tab-1", "exec-key")?.alwaysUse).toBe(true);
    expect(store.peek("tab-1", "plain")?.alwaysUse).toBe(false);
  });

  it("publishes sorted non-sensitive summaries without values", () => {
    const store = new SessionSecretStore();
    store.set("tab-1", "b-key", "secret-bbb", {
      pinnedOrigin: "https://api.example.com",
      alwaysUse: true,
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    store.set("tab-1", "a-key", "secret-aaa", {
      now: new Date("2026-12-02T09:00:00.000Z"),
    });
    const summaries = store.summaries("tab-1");
    expect(summaries).toEqual([
      {
        name: "a-key",
        pinnedOrigin: null,
        alwaysUse: false,
        useCount: 0,
        createdAt: "2026-12-02T09:00:00.000Z",
      },
      {
        name: "b-key",
        pinnedOrigin: "https://api.example.com",
        alwaysUse: true,
        useCount: 0,
        createdAt: "2026-12-02T10:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(summaries)).not.toContain("secret-aaa");
    expect(JSON.stringify(summaries)).not.toContain("secret-bbb");
  });
});

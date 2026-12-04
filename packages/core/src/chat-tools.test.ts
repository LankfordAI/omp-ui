import { describe, expect, it } from "vitest";
import {
  applyChatToolOverrides,
  normalizeChatToolOverrides,
  withChatToolOverride,
  withoutChatToolOverride,
} from "./chat-tools";
import { writeChatOverlay } from "./chat-overlay";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ScopedCapabilitiesResult, ToolsAtScope } from "./types";

type ToolRow = ToolsAtScope["items"][number];

function catalog(items: ToolRow[]): ScopedCapabilitiesResult {
  return {
    skills: { status: "error", message: "not under test" },
    tools: { status: "available", items },
    agentDir: null,
    projectConfigPath: null,
    ompVersion: null,
  };
}

const rows = [
  { tool: "bash", key: "bash.enabled", enabled: true, layer: "default" as const },
  { tool: "checkpoint", key: "checkpoint.enabled", enabled: true, layer: "default" as const },
  { tool: "rewind", key: "checkpoint.enabled", enabled: true, layer: "default" as const },
];

describe("applyChatToolOverrides", () => {
  it("folds stored overrides into the display rows", () => {
    const result = applyChatToolOverrides(catalog(rows), { bash: false });
    expect(result.tools.status).toBe("available");
    if (result.tools.status !== "available") return;
    const bash = result.tools.items.find((row) => row.tool === "bash");
    expect(bash?.enabled).toBe(false);
    expect(bash?.layer).toBe("default");
    // Untouched rows keep the global value.
    expect(result.tools.items.find((row) => row.tool === "checkpoint")?.enabled).toBe(true);
  });

  it("leaves an errored tools section alone", () => {
    const errored = catalog([]);
    errored.tools = { status: "error", message: "boom" };
    expect(applyChatToolOverrides(errored, { bash: false }).tools).toEqual({
      status: "error",
      message: "boom",
    });
  });
});

describe("normalizeChatToolOverrides", () => {
  it("collapses gate-key siblings deterministically to the first table entry", () => {
    expect(
      normalizeChatToolOverrides({ rewind: false, checkpoint: true }),
    ).toEqual({ checkpoint: true });
    expect(
      normalizeChatToolOverrides({ checkpoint: false, rewind: true }),
    ).toEqual({ checkpoint: false });
  });

  it("keeps unknown tools inert rather than dropping them", () => {
    expect(normalizeChatToolOverrides({ retired_tool: true })).toEqual({
      retired_tool: true,
    });
  });
});

describe("withChatToolOverride / withoutChatToolOverride", () => {
  it("writes a toggle to both gate-key siblings", () => {
    expect(withChatToolOverride({}, "checkpoint", false)).toEqual({
      checkpoint: false,
      rewind: false,
    });
    expect(withChatToolOverride({ bash: false }, "bash", true)).toEqual({
      bash: true,
    });
  });

  it("rejects unknown tools before any write", () => {
    expect(() => withChatToolOverride({}, "nope", true)).toThrow(
      /refusing to toggle unknown tool gate: nope/,
    );
    expect(() => withoutChatToolOverride({}, "nope")).toThrow(
      /refusing to toggle unknown tool gate: nope/,
    );
  });

  it("clearing removes the whole gate-key group", () => {
    const map = withChatToolOverride({}, "checkpoint", false);
    expect(withoutChatToolOverride(map, "rewind")).toEqual({});
  });
});

describe("writeChatOverlay tool gates", () => {
  it("emits nested gate blocks deduplicated by settings key", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-overlay-"));
    try {
      const file = writeChatOverlay(dir, true, {
        bash: false,
        checkpoint: false,
        rewind: false,
      });
      expect(file).not.toBeNull();
      const content = fs.readFileSync(file as string, "utf8");
      expect(content).toBe(
        "mnemopi:\n  scoping: global\nbash:\n  enabled: false\ncheckpoint:\n  enabled: false\n",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops unknown tool names and keeps the memory pin alone when empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-overlay-"));
    try {
      const file = writeChatOverlay(dir, true, { retired_tool: false });
      expect(fs.readFileSync(file as string, "utf8")).toBe("mnemopi:\n  scoping: global\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes the artifact for a non-chat record", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-overlay-"));
    try {
      writeChatOverlay(dir, true, { bash: false });
      expect(writeChatOverlay(dir, false, { bash: false })).toBeNull();
      expect(fs.existsSync(path.join(dir, "omp-ui-chat.yml"))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

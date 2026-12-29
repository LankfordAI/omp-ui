import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_BRIDGE_COMMAND,
  APPROVAL_BRIDGE_STATUS_KEY,
  denyApprovalArgs,
  parseLiveApprovalMode,
} from "./approval-bridge";
import {
  approvalBridgeExtensionPath,
  writeApprovalBridgeExtension,
} from "./approval-bridge-extension";
import {
  transpileGeneratedExtension,
  typecheckGeneratedExtension,
} from "./generated-extension-test-utils";

const dirs: string[] = [];
function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-approval-bridge-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function loadHandler() {
  const file = writeApprovalBridgeExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  const output = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", output)(loaded, loaded.exports);
  let registeredName = "";
  let handler: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;
  loaded.exports.default!({
    registerCommand(name: string, opts: { handler: typeof handler }) {
      registeredName = name;
      handler = opts.handler;
    },
  });
  expect(registeredName).toBe(APPROVAL_BRIDGE_COMMAND);
  return handler!;
}

describe("writeApprovalBridgeExtension", () => {
  it("writes a strict TypeScript extension omp can load", () => {
    const file = writeApprovalBridgeExtension(tempLineage());
    expect(file).toBe(approvalBridgeExtensionPath(path.dirname(file)));
    typecheckGeneratedExtension(file);
  });

  it("publishes the live approval mode when called with empty args", async () => {
    const handler = loadHandler();
    const statuses = new Map<string, string | undefined>();
    await handler("", {
      ui: { setStatus: (k: string, v: string | undefined) => statuses.set(k, v) },
      getApprovalMode: () => "write",
    });
    expect(parseLiveApprovalMode(statuses.get(APPROVAL_BRIDGE_STATUS_KEY))).toBe("write");
  });

  it("resolves a single answerable pending approval with a prefixed reason", async () => {
    const handler = loadHandler();
    const resolved: Array<[string, string, { reason?: string } | undefined]> = [];
    await handler(denyApprovalArgs("call-1", "use rg instead"), {
      ui: { setStatus: () => {} },
      getPendingToolApprovals: () => [
        { approvalId: "appr-1", toolCallId: "call-1", answerable: true },
      ],
      resolveToolApproval: (id: string, dec: string, opts?: { reason?: string }) => {
        resolved.push([id, dec, opts]);
      },
    });
    expect(resolved).toEqual([
      ["appr-1", "deny", { reason: "The user denied this call: use rg instead" }],
    ]);
  });

  it("does nothing for zero matches, two matches, or non-answerable matches", async () => {
    const handler = loadHandler();
    const resolved: unknown[] = [];
    const resolveToolApproval = (...args: unknown[]) => resolved.push(args);

    // Zero matches
    await handler(denyApprovalArgs("call-missing", "nope"), {
      ui: { setStatus: () => {} },
      getPendingToolApprovals: () => [],
      resolveToolApproval,
    });
    // Two matches
    await handler(denyApprovalArgs("call-dup", "nope"), {
      ui: { setStatus: () => {} },
      getPendingToolApprovals: () => [
        { approvalId: "a1", toolCallId: "call-dup", answerable: true },
        { approvalId: "a2", toolCallId: "call-dup", answerable: true },
      ],
      resolveToolApproval,
    });
    // Non-answerable match
    await handler(denyApprovalArgs("call-no", "nope"), {
      ui: { setStatus: () => {} },
      getPendingToolApprovals: () => [
        { approvalId: "a3", toolCallId: "call-no", answerable: false },
      ],
      resolveToolApproval,
    });
    expect(resolved).toEqual([]);
  });

  it("throws on malformed arguments", async () => {
    const handler = loadHandler();
    const ctx = { ui: { setStatus: () => {} } };
    await expect(handler("not-json", ctx)).rejects.toThrow("malformed request");
    await expect(handler(JSON.stringify({ toolCallId: "c1" }), ctx)).rejects.toThrow(
      "malformed request",
    );
    await expect(
      handler(JSON.stringify({ toolCallId: "c1", reason: "  " }), ctx),
    ).rejects.toThrow("malformed request");
    await expect(
      handler(JSON.stringify({ toolCallId: "c1", reason: "ok", extra: 1 }), ctx),
    ).rejects.toThrow("malformed request");
  });
});

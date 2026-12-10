// Remote host controls slice tests (issue #1272, omp 19.1): frame construction
// per verb, the version gate, and the rejection latch — including the rule
// that a refused verb is never retried and never re-sent as another verb.
import { beforeEach, describe, expect, it } from "vitest";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import { rpcTabState } from "../../test/fixtures";
import { h } from "../../test/store-harness";

const withVersion = (ompVersion: string): CapabilitySnapshot =>
  ({ ompVersion }) as unknown as CapabilitySnapshot;

/** Answers every outstanding command with `data`, so method promises settle.
 *  The shared `h.sent` log is kept intact: assertions read it afterwards. */
const settleAll = async (data: unknown = {}): Promise<void> => {
  for (let wave = 0; wave < 3; wave++) {
    await h.flushMicrotasks();
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, data);
  }
};

const sentOf = (type: string): Record<string, unknown>[] =>
  h.sent.filter(({ cmd }) => cmd.type === type).map(({ cmd }) => cmd);

const useHost = (patch: Parameters<typeof rpcTabState>[0] = {}): void => {
  h.useStore.setState({
    rpc: {
      [h.TAB]: rpcTabState({
        capabilities: withVersion("19.1.0"),
        ...patch,
      }),
    },
  });
};

beforeEach(() => {
  h.backendState = h.stateWithRecord("sess-1");
  h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpcTabState() } });
  h.sent.length = 0;
});

describe("continueRun", () => {
  it("sends resume and re-reads state once the continuation is under way", async () => {
    useHost();
    const promise = h.useStore.getState().continueRun(h.TAB);
    expect(sentOf("resume")).toHaveLength(1);
    await settleAll();
    await expect(promise).resolves.toBe(true);
    // The post-ack get_state re-read settles the running state; no other
    // verb may ride a continue (no prompt/abort fallback).
    const types = h.sent.map(({ cmd }) => cmd.type);
    expect(types).toContain("get_state");
    expect(types).not.toContain("prompt");
    expect(types).not.toContain("abort");
    expect(types).not.toContain("steer");
  });

  it("sends nothing to an omp older than 19.1 and reports refusal", async () => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ capabilities: withVersion("19.0.1") }) },
    });
    await expect(h.useStore.getState().continueRun(h.TAB)).resolves.toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("treats an unknown version as old", async () => {
    useHost({ capabilities: null });
    await expect(h.useStore.getState().continueRun(h.TAB)).resolves.toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("latches off on \"Unknown command\" and sends nothing further — never a fallback", async () => {
    useHost();
    const promise = h.useStore.getState().continueRun(h.TAB);
    h.respond(h.TAB, sentOf("resume")[0]!, "Unknown command: resume", false);
    await expect(promise).resolves.toBe(false);
    expect(h.useStore.getState().rpc[h.TAB]!.hostControlsUnsupported).toBe(true);
    // A second attempt — and the sibling verbs — stay silent.
    await expect(h.useStore.getState().continueRun(h.TAB)).resolves.toBe(false);
    await expect(h.useStore.getState().deliverQueue(h.TAB)).resolves.toBe(false);
    expect(sentOf("resume")).toHaveLength(1);
    expect(sentOf("abort_and_deliver_queue")).toHaveLength(0);
    expect(sentOf("prompt")).toHaveLength(0);
  });

  it("keeps a non-refusal failure on the banner without latching", async () => {
    useHost();
    const promise = h.useStore.getState().continueRun(h.TAB);
    h.respond(h.TAB, sentOf("resume")[0]!, "Nothing to resume", false);
    await expect(promise).resolves.toBe(false);
    expect(h.useStore.getState().rpc[h.TAB]!.hostControlsUnsupported).toBeUndefined();
    expect(h.useStore.getState().rpc[h.TAB]!.failure?.message).toContain("Nothing to resume");
  });

  it("refuses while the tab accepts no commands", async () => {
    useHost({ status: "starting" });
    await expect(h.useStore.getState().continueRun(h.TAB)).resolves.toBe(false);
    expect(h.sent).toEqual([]);
  });
});

describe("deliverQueue", () => {
  it("sends abort_and_deliver_queue; aborted:true re-reads state, with no abort/prompt fallback", async () => {
    useHost();
    const promise = h.useStore.getState().deliverQueue(h.TAB);
    expect(sentOf("abort_and_deliver_queue")).toHaveLength(1);
    await settleAll({ aborted: true });
    await expect(promise).resolves.toBe(true);
    const types = h.sent.map(({ cmd }) => cmd.type);
    expect(types).toContain("get_state");
    expect(types).not.toContain("abort");
    expect(types).not.toContain("prompt");
    expect(types).not.toContain("abort_and_prompt");
  });

  it("treats aborted:false as a success-shaped no-op — the queue did not move", async () => {
    useHost();
    const promise = h.useStore.getState().deliverQueue(h.TAB);
    h.respond(h.TAB, sentOf("abort_and_deliver_queue")[0]!, { aborted: false });
    await expect(promise).resolves.toBe(true);
    await h.flushMicrotasks();
    expect(sentOf("get_state")).toHaveLength(0);
  });

  it("latches off on \"Unknown command\" without retrying or falling back", async () => {
    useHost();
    const promise = h.useStore.getState().deliverQueue(h.TAB);
    h.respond(h.TAB, sentOf("abort_and_deliver_queue")[0]!, "Unknown command: abort_and_deliver_queue", false);
    await expect(promise).resolves.toBe(false);
    expect(h.useStore.getState().rpc[h.TAB]!.hostControlsUnsupported).toBe(true);
    expect(sentOf("abort")).toHaveLength(0);
    expect(sentOf("abort_and_deliver_queue")).toHaveLength(1);
  });

  it("sends nothing to an omp older than 19.1", async () => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ capabilities: withVersion("19.0.1") }) },
    });
    await expect(h.useStore.getState().deliverQueue(h.TAB)).resolves.toBe(false);
    expect(h.sent).toEqual([]);
  });
});

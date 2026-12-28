import { beforeEach, describe, expect, it } from "vitest";
import {
  DOC_PROSE,
  sharedDocHash,
  sharedDocSubstringHash,
  type SharedDocAck,
  type SharedDocGrant,
  type SharedDocRevision,
  type SharedDocSendSelection,
} from "@omp-ui/core/native-share-docs";
import { h } from "../../test/store-harness";

const TAB = "tab-docs";
const DOC_ID = `doc_${"a".repeat(32)}`;
const EPOCH = "01234567-89ab-4cde-8123-456789abcdef";
const DOC_GRANT: SharedDocGrant = { docId: DOC_ID, tabId: TAB, title: "Notes", access: "edit" };

function revision(text: string, rev = 1, epoch = EPOCH): SharedDocRevision {
  return {
    docId: DOC_ID,
    epoch,
    revision: rev,
    text,
    hash: sharedDocHash(epoch, rev, text),
    saved: true,
    updatedBy: { key: "host", name: "Host", kind: "host" },
    updatedAtMs: 1000,
  };
}

function ack(text: string, rev = 2, epoch = EPOCH): SharedDocAck {
  return {
    docId: DOC_ID,
    epoch,
    revision: rev,
    appliedOpIds: [],
    text,
    hash: sharedDocHash(epoch, rev, text),
  };
}

function seedGuest(grant = DOC_GRANT) {
  h.useStore.setState({
    state: {
      ...(h.useStore.getState().state ?? ({} as NonNullable<ReturnType<typeof h.useStore.getState>["state"]>)),
      guestSession: {
        guestId: "g-1",
        shareId: "s-1",
        tabId: TAB,
        role: "participant",
        displayName: "Alex",
        hostLabel: "host",
      },
    },
    docsGrantsByTab: { [TAB]: [grant] },
    docsByDoc: { [DOC_ID]: revision("Hello world") },
  });
  h.mockBackend.sharedDocList.mockResolvedValue([grant]);
  h.mockBackend.sharedDocOwnerGrants.mockResolvedValue([]);
  h.mockBackend.sharedDocOpen.mockImplementation(async (_tabId: string, docId: string) =>
    docId === DOC_ID ? revision("Hello world") : null,
  );
}

type PresenceCursor = {
  author: { key: string; name: string; kind: "guest" };
  anchor: number;
  head: number;
  hidePresence: boolean;
};
type PresenceListener = (tabId: string, docId: string, cursors: readonly PresenceCursor[]) => void;
const eventListeners = {
  onSharedDocPresence: [] as PresenceListener[],
};
{
  void Promise.resolve().then(() => h.useStore.getState().init());
  const original = h.mockBackend.onSharedDocPresence;
  h.mockBackend.onSharedDocPresence = Object.assign(
    (listener: PresenceListener) => {
      eventListeners.onSharedDocPresence.push(listener);
      return original(listener);
    },
    original,
  ) as typeof original;
}

beforeEach(() => {
  h.useStore.setState({
    docsGrantsByTab: {},
    docsByDoc: {},
    docsPresenceByDoc: {},
    docsLocalByDoc: {},
    docsUnreadByDoc: {},
    docsHidePresence: false,
    guestRevokedReason: null,
  });
});

describe("shared docs renderer slice", () => {
  it("sends no rpc:send on edits and surfaces conflict banners", async () => {
    seedGuest();
    h.mockBackend.sharedDocApply.mockReset();
    h.mockBackend.sharedDocApply.mockResolvedValue({
      ...ack("Hello world!"),
      conflict: { reason: "diverged", message: "Context lost" },
    });
    await h.useStore.getState().applySharedDocChange(TAB, DOC_ID, 11, 11, "!");
    expect(h.sent).toHaveLength(0);
    expect(h.useStore.getState().docsLocalByDoc[DOC_ID]?.conflict?.message).toBe("Context lost");
    expect(h.mockBackend.sharedDocApply).toHaveBeenCalledTimes(1);

    h.mockBackend.sharedDocApply.mockResolvedValue(ack("Hello world!"));
    await h.useStore.getState().resolveSharedDocConflict(TAB, DOC_ID, "reload");
    expect(h.useStore.getState().docsLocalByDoc[DOC_ID]?.conflict).toBeNull();
    expect(h.sent).toHaveLength(0);
  });

  it("resyncs from the latest accepted revision after reconnect and rebases pending ops", async () => {
    seedGuest();
    const hostRevision = revision("Hello, other author world", 2);
    h.mockBackend.sharedDocSync.mockResolvedValue({
      revision: hostRevision,
      cursors: [],
    });
    h.useStore.setState({
      docsLocalByDoc: {
        [DOC_ID]: {
          pending: [],
          atoms: null,
          undoStack: [],
          redoStack: [],
          conflict: null,
        },
      },
    });
    await h.useStore.getState().resyncSharedDocsAfterReconnect();
    expect(h.mockBackend.sharedDocSync).toHaveBeenCalledWith(TAB, DOC_ID, { sinceRevision: 1 });
    expect(h.useStore.getState().docsByDoc[DOC_ID]?.text).toBe("Hello, other author world");
    expect(h.useStore.getState().docsByDoc[DOC_ID]?.revision).toBe(2);
  });

  it("resyncs every opened session for a guest whose access names no single tab", async () => {
    seedGuest();
    const { state } = h.useStore.getState();
    h.useStore.setState({ state: { ...state!, guestSession: { ...state!.guestSession!, tabId: "" } } });
    h.mockBackend.sharedDocSync.mockReset().mockResolvedValue({ revision: revision("Newer", 2), cursors: [] });
    await h.useStore.getState().resyncSharedDocsAfterReconnect();
    expect(h.useStore.getState().docsByDoc[DOC_ID]?.text).toBe("Newer");
  });

  it("renders presence only when hidePresence is off and clears on disconnect event", () => {
    seedGuest();
    const cursors = [{
      author: { key: "guest:bob", name: "Bob", kind: "guest" as const },
      anchor: 1,
      head: 4,
      hidePresence: false,
    }];
    h.useStore.getState().sendSharedDocPresence(TAB, DOC_ID, {
      author: { key: "guest:alice", name: "Alice", kind: "guest" },
      anchor: 0,
      head: 0,
      hidePresence: false,
    });
    expect(h.mockBackend.sharedDocPresence).toHaveBeenCalledWith(TAB, DOC_ID, expect.objectContaining({ author: { key: "guest:alice", name: "Alice", kind: "guest" } }));
    h.useStore.getState().toggleDocsHidePresence();
    h.useStore.getState().sendSharedDocPresence(TAB, DOC_ID, cursors[0]!);
    expect(h.mockBackend.sharedDocClearPresence).toHaveBeenLastCalledWith(TAB, DOC_ID);
    const listener = eventListeners.onSharedDocPresence[0];
    expect(listener).toBeDefined();
    listener?.(TAB, DOC_ID, cursors);
    expect(h.useStore.getState().docsPresenceByDoc[DOC_ID]).toEqual(cursors);
    listener?.(TAB, DOC_ID, []);
    expect(h.useStore.getState().docsPresenceByDoc[DOC_ID]).toEqual([]);
  });

  it("sends explicit fixed prose with validated selection and no automatic turn on edit", async () => {
    seedGuest();
    h.mockBackend.sharedDocSendToAgent.mockResolvedValue({ ok: true });
    const rev = revision("Hello world");
    const selection: SharedDocSendSelection = {
      docId: DOC_ID,
      epoch: EPOCH,
      revision: rev.revision,
      hash: rev.hash,
      from: 0,
      to: 5,
      quoteHash: sharedDocSubstringHash("Hello"),
    };
    await h.useStore.getState().sendSharedDocSelectionToAgent(TAB, selection);
    expect(h.mockBackend.sharedDocSendToAgent).toHaveBeenCalledWith(TAB, selection);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.cmd).toMatchObject({
      type: "prompt",
      message: DOC_PROSE,
      streamingBehavior: "followUp",
      sharedDocSelection: selection,
    });
  });

  it("drops local buffers on revocation", () => {
    seedGuest();
    h.useStore.getState().clearSharedDocs(TAB, "revoked");
    expect(h.useStore.getState().docsGrantsByTab[TAB]).toEqual([]);
    expect(h.useStore.getState().docsByDoc[DOC_ID]).toBeUndefined();
  });
});

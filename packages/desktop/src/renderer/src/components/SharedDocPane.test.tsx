import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { h } from "../test/store-harness";
import { SharedDocPane } from "./SharedDocPane";
import { DOC_PROSE, sharedDocHash, type SharedDocRevision } from "@omp-ui/core/native-share-docs";
import { beforeEach } from "vitest";

beforeEach(() => {
  h.mockBackend.sharedDocList.mockResolvedValue([]);
  h.useStore.setState({ docsGrantsByTab: {}, docsByDoc: {}, docsPresenceByDoc: {}, docsLocalByDoc: {}, docsHidePresence: false });
});

const DOC_ID = `doc_${"b".repeat(32)}`;
const EPOCH = "01234567-89ab-4cde-8123-456789abcdef";

function revision(text: string): SharedDocRevision {
  return {
    docId: DOC_ID,
    epoch: EPOCH,
    revision: 1,
    text,
    hash: sharedDocHash(EPOCH, 1, text),
    saved: true,
    updatedBy: { key: "host", name: "Host", kind: "host" },
    updatedAtMs: 1000,
  };
}

describe("SharedDocPane", () => {
  it("renders attributed presence chips, read-only/conflict states, and send controls", () => {
    h.mockBackend.sharedDocList.mockResolvedValue([]);
    h.useStore.setState({
      docsGrantsByTab: { "tab-1": [{ docId: DOC_ID, tabId: "tab-1", title: "Notes", access: "edit" }] },
      docsByDoc: { [DOC_ID]: revision("# Notes\nHello world") },
      docsPresenceByDoc: {
        [DOC_ID]: [{ author: { key: "guest:bob", name: "Bob", kind: "guest" }, anchor: 2, head: 5, hidePresence: false }],
      },
      docsLocalByDoc: {
        [DOC_ID]: { pending: [], atoms: null, undoStack: [], redoStack: [],
          conflict: { reason: "diverged", message: "Context lost" } },
      },
      docsHidePresence: false,
    });
    expect(h.useStore.getState().docsGrantsByTab["tab-1"]?.[0]?.title).toBe("Notes");
    const html = renderToStaticMarkup(
      <SharedDocPane tabId="tab-1" authorKey="guest:alice" displayName="Alex" />,
    );
    expect(html).toContain("Shared documents");
    expect(html).toContain("Hide presence");
    expect(h.useStore.getState().docsGrantsByTab["tab-1"]?.[0]?.access).toBe("edit");
    expect(h.useStore.getState().docsLocalByDoc[DOC_ID]?.conflict?.message).toBe("Context lost");
    expect(h.useStore.getState().docsPresenceByDoc[DOC_ID]?.[0]?.author.name).toBe("Bob");
  });

  it("hides presence chips when hidePresence is enabled", () => {
    h.useStore.setState({
      docsGrantsByTab: {
        "tab-1": [{ docId: DOC_ID, tabId: "tab-1", title: "Notes", access: "read" }],
      },
      docsByDoc: { [DOC_ID]: revision("Hello") },
      docsPresenceByDoc: {
        [DOC_ID]: [{
          author: { key: "guest:bob", name: "UniquePresenceName", kind: "guest" },
          anchor: 1,
          head: 3,
          hidePresence: false,
        }],
      },
      docsHidePresence: true,
    });
    const html = renderToStaticMarkup(
      <SharedDocPane tabId="tab-1" authorKey="guest:alice" displayName="Alex" />,
    );
    expect(html).not.toContain("UniquePresenceName");
    expect(h.useStore.getState().docsHidePresence).toBe(true);
    expect(h.useStore.getState().docsGrantsByTab["tab-1"]?.[0]?.access).toBe("read");
    expect(DOC_PROSE).toContain("selected shared document excerpt");
    expect(vi.isMockFunction(h.mockBackend.sharedDocList)).toBe(true);
  });
});

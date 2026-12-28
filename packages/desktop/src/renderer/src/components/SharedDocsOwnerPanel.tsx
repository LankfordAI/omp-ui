/** Owner controls for session-scoped shared Markdown documents. */

import { useEffect, useState } from "react";
import type { NativeShareGuestSummary } from "@omp-ui/core/native-share";
import type { SharedDocAccess, SharedDocEdit } from "@omp-ui/core/native-share-docs";
import { randomUuid } from "../lib/random-id";
import { useStore } from "../store";
import { Button, Label } from "./ui";

const EMPTY_GRANTS: never[] = [];
const EMPTY_OWNER_GRANTS: never[] = [];

export function SharedDocsOwnerPanel({ tabId, guests }: {
  tabId: string;
  guests: readonly NativeShareGuestSummary[];
}) {
  const grants = useStore((s) => s.docsGrantsByTab[tabId]) ?? EMPTY_GRANTS;
  const ownerGrants = useStore((s) => s.docsOwnerGrantsByTab[tabId]) ?? EMPTY_OWNER_GRANTS;
  const applyEdit = useStore((s) => s.applySharedDocEdit);
  const refreshSharedDoc = useStore((s) => s.refreshSharedDoc);
  const refreshOwnerGrants = useStore((s) => s.refreshSharedDocOwnerGrants);
  const [title, setTitle] = useState("");
  const [draftTitles, setDraftTitles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshSharedDoc(tabId, "");
    void refreshOwnerGrants(tabId);
  }, [tabId, refreshOwnerGrants, refreshSharedDoc]);

  const run = async (edit: SharedDocEdit) => {
    setBusy(true);
    try {
      await applyEdit(tabId, edit);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded border border-line bg-raised px-3 py-2.5 text-xs">
      <Label>Shared documents</Label>
      <div className="flex gap-2">
        <input
          className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
          placeholder="New document title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="New document title"
        />
        <Button
          size="xs"
          disabled={busy || title.trim().length === 0}
          onClick={() => {
            void run({ kind: "create", tabId, epoch: randomUuid(), title: title.trim().slice(0, 120), text: "" });
            setTitle("");
          }}
        >
          Create document
        </Button>
      </div>
      {grants.length === 0 && <p className="text-ink-faint">No shared documents for this session.</p>}
      <ul className="flex flex-col gap-2">
        {grants.map((doc) => (
          <li key={doc.docId} className="flex flex-col gap-1 rounded border border-line bg-surface px-2 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <input
                className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 text-xs text-ink"
                value={draftTitles[doc.docId] ?? doc.title}
                onChange={(e) => setDraftTitles((prev) => ({ ...prev, [doc.docId]: e.target.value.slice(0, 120) }))}
                onBlur={() => {
                  const next = draftTitles[doc.docId];
                  setDraftTitles((prev) => {
                    const rest = { ...prev };
                    delete rest[doc.docId];
                    return rest;
                  });
                  if (next !== undefined && next.trim() && next !== doc.title) {
                    void run({ kind: "rename", docId: doc.docId, title: next.trim() });
                  }
                }}
                aria-label={`Title for ${doc.title}`}
              />
              <Button size="xs" variant="ghost" tone="rose" disabled={busy} onClick={() => void run({ kind: "delete", docId: doc.docId })}>
                Delete
              </Button>
            </div>
            {guests.length > 0 && (
              <div className="flex flex-wrap gap-2 pl-1">
                {guests.map((guest) => (
                  <label key={guest.guestId} className="flex items-center gap-1 text-ink-mid">
                    <input
                      type="checkbox"
                      checked={ownerGrants.some((g) =>
                        g.docId === doc.docId && g.principal === "guest" &&
                        g.principalId === guest.guestId && g.access === "edit",
                      )}
                      disabled={busy}
                      onChange={(e) => {
                        if (e.target.checked) {
                          const access: SharedDocAccess = "edit";
                          void run({ kind: "grant", docId: doc.docId, principal: "guest", principalId: guest.guestId, access });
                        } else {
                          void run({ kind: "revoke", docId: doc.docId, principal: "guest", principalId: guest.guestId });
                        }
                      }}
                    />
                    <span>Can edit — {guest.displayName}</span>
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

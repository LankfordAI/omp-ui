/** Shared document list, attributed CodeMirror editor, conflict banner, and explicit send preview. */

import { useEffect, useMemo, useState } from "react";
import {
  DOC_PROSE,
  atomsToText,
  sharedDocSubstringHash,
  type SharedDocId,
  type SharedDocSendSelection,
} from "@omp-ui/core/native-share-docs";
import { useStore } from "../store";
import { Button } from "./ui";
import { SharedDocEditor } from "./SharedDocEditor";

const EMPTY_GRANTS: never[] = [];

interface Props {
  tabId: string;
  authorKey: string;
  displayName: string;
  onClose?(): void;
}

export function SharedDocPane({ tabId, authorKey, displayName, onClose }: Props) {
  const grants = useStore((s) => s.docsGrantsByTab[tabId]) ?? EMPTY_GRANTS;
  const docsByDoc = useStore((s) => s.docsByDoc);
  const presence = useStore((s) => s.docsPresenceByDoc);
  const locals = useStore((s) => s.docsLocalByDoc);
  const unread = useStore((s) => s.docsUnreadByDoc);
  const hidePresence = useStore((s) => s.docsHidePresence);
  const revokedReason = useStore((s) => s.guestRevokedReason);
  const refreshSharedDoc = useStore((s) => s.refreshSharedDoc);
  const applyChange = useStore((s) => s.applySharedDocChange);
  const undoSharedDoc = useStore((s) => s.undoSharedDoc);
  const redoSharedDoc = useStore((s) => s.redoSharedDoc);
  const resolveConflict = useStore((s) => s.resolveSharedDocConflict);
  const markRead = useStore((s) => s.markSharedDocRead);
  const sendPresence = useStore((s) => s.sendSharedDocPresence);
  const toggleHidePresence = useStore((s) => s.toggleDocsHidePresence);
  const sendPrompt = useStore((s) => s.sendPrompt);

  const [selectedDoc, setSelectedDoc] = useState<SharedDocId | null>(null);
  const [selectionRange, setSelectionRange] = useState<{ from: number; to: number } | null>(null);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<SharedDocSendSelection | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void refreshSharedDoc(tabId, "");
  }, [tabId, refreshSharedDoc]);

  const activeId = selectedDoc && grants.some((g) => g.docId === selectedDoc)
    ? selectedDoc
    : grants[0]?.docId ?? null;
  const grant = grants.find((g) => g.docId === activeId);
  const revision = activeId ? docsByDoc[activeId] : undefined;
  const local = activeId ? locals[activeId] : undefined;
  const text = activeId && local?.atoms ? atomsToText(local.atoms) : revision?.text ?? "";
  const canEdit = !!grant && grant.access === "edit" && !revokedReason;
  const cursors = useMemo(
    () => (activeId ? presence[activeId] ?? [] : []).filter((c) => c.author.key !== authorKey),
    [activeId, presence, authorKey],
  );

  useEffect(() => {
    if (!activeId) return;
    sendPresence(tabId, activeId, {
      author: { key: authorKey, name: displayName, kind: revokedReason ? "host" : "guest" },
      anchor: 0,
      head: 0,
      hidePresence,
    });
    return () => sendPresence(tabId, activeId, null);
  }, [activeId, authorKey, displayName, hidePresence, revokedReason, sendPresence, tabId]);

  const openDoc = (docId: SharedDocId) => {
    if (activeId) sendPresence(tabId, activeId, null);
    setSelectedDoc(docId);
    setSelectionRange(null);
    setPreview(null);
    setError(null);
    markRead(docId);
    void refreshSharedDoc(tabId, docId);
  };

  const onSelectionChange = (anchor: number, head: number) => {
    setSelectionRange(anchor === head ? null : { from: Math.min(anchor, head), to: Math.max(anchor, head) });
    if (activeId) {
      sendPresence(tabId, activeId, {
        author: { key: authorKey, name: displayName, kind: revokedReason ? "host" : "guest" },
        anchor,
        head,
        hidePresence,
      });
    }
  };

  const buildSelection = (): SharedDocSendSelection | null => {
    if (!activeId || !revision || local?.pending.length || !selectionRange || selectionRange.from === selectionRange.to) return null;
    const quote = revision.text.slice(selectionRange.from, selectionRange.to);
    return {
      docId: activeId,
      epoch: revision.epoch,
      revision: revision.revision,
      hash: revision.hash,
      from: selectionRange.from,
      to: selectionRange.to,
      quoteHash: sharedDocSubstringHash(quote),
      ...(note.trim() ? { note: note.trim().slice(0, 2000) } : {}),
    };
  };

  const confirmSend = async () => {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const sent = await sendPrompt(tabId, DOC_PROSE, "follow_up", undefined, undefined, { sharedDocSelection: preview });
      if (sent === false) {
        setError("Selection could not be sent. Reload the document and try again.");
        return;
      }
      setPreview(null);
      setSelectionRange(null);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send selection");
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="shared-doc-pane flex h-full min-h-0 flex-col border-l border-line bg-surface" aria-label="Shared documents">
      <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 text-sm">
        <h2 className="font-medium text-ink">Shared documents</h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            selected={hidePresence}
            onClick={toggleHidePresence}
            title="Hide presence decorations"
          >
            Hide presence
          </Button>
          {onClose && <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>}
        </div>
      </header>
      {revokedReason && <p className="px-3 py-2 text-xs text-danger">{revokedReason}</p>}
      <nav className="flex max-h-32 flex-col overflow-y-auto border-b border-line" aria-label="Document list">
        {grants.length === 0 && <p className="px-3 py-2 text-xs text-muted">No shared documents yet.</p>}
        {grants.map((g) => (
          <button
            key={g.docId}
            type="button"
            onClick={() => openDoc(g.docId)}
            className={`flex items-center justify-between px-3 py-1.5 text-left text-xs ${
              g.docId === activeId ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink"
            }`}
          >
            <span>{g.title}</span>
            <span className="flex items-center gap-2">
              {(unread[g.docId] ?? 0) > 0 && <span className="shared-doc-unread">{unread[g.docId]}</span>}
              <span>{g.access === "edit" ? "Can edit" : "Read only"}</span>
            </span>
          </button>
        ))}
      </nav>
      {activeId && cursors.length > 0 && !hidePresence && (
        <div className="flex flex-wrap gap-1 border-b border-line px-3 py-1 text-xs text-muted">
          {cursors.map((c) => <span key={c.author.key} className="shared-doc-presence-chip">{c.author.name}</span>)}
        </div>
      )}
      {local?.conflict && (
        <div className="border-b border-warning/40 bg-warning/10 px-3 py-2 text-xs text-ink" role="alert">
          <p className="font-medium">Document conflict</p>
          <p className="text-muted">{local.conflict.message}</p>
          <div className="mt-1 flex gap-2">
            <Button size="sm" onClick={() => void resolveConflict(tabId, activeId!, "reload")}>Reload from host</Button>
            <Button size="sm" variant="ghost" onClick={() => void resolveConflict(tabId, activeId!, "copy")}>Copy local draft</Button>
          </div>
        </div>
      )}
      {error && <p className="px-3 py-1 text-xs text-danger" role="alert">{error}</p>}
      <div className="shared-doc-scroll min-h-0 flex-1 overflow-y-auto">
        {revision ? (
          <SharedDocEditor
            text={text}
            cursors={cursors}
            hidePresence={hidePresence}
            editable={canEdit}
            onChange={(from, to, insert) => { void applyChange(tabId, activeId!, from, to, insert); }}
            onSelectionChange={onSelectionChange}
          />
        ) : (
          <p className="px-3 py-4 text-xs text-muted">Select a document to view it.</p>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-xs">
        <Button size="sm" variant="ghost" disabled={!canEdit || !local?.undoStack.length} onClick={() => void undoSharedDoc(tabId, activeId!)}>Undo</Button>
        <Button size="sm" variant="ghost" disabled={!canEdit || !local?.redoStack.length} onClick={() => void redoSharedDoc(tabId, activeId!)}>Redo</Button>
        {selectionRange && revision && !local?.pending.length && !revokedReason && (
          <>
            <input
              className="min-w-0 flex-1 rounded border border-line bg-raised px-2 py-1 text-xs text-ink"
              placeholder="Optional note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-label="Optional note"
            />
            <Button size="sm" onClick={() => setPreview(buildSelection())}>Send selection to agent</Button>
          </>
        )}
      </footer>
      {preview && (
        <SharedDocSendPreview
          displayName={displayName}
          quote={revision?.text.slice(preview.from, preview.to) ?? ""}
          sending={sending}
          onCancel={() => setPreview(null)}
          onSend={() => void confirmSend()}
        />
      )}
    </section>
  );
}

function SharedDocSendPreview({ displayName, quote, sending, onCancel, onSend }: {
  displayName: string;
  quote: string;
  sending: boolean;
  onCancel(): void;
  onSend(): void;
}) {
  return (
    <div className="border-t border-line bg-raised px-3 py-2 text-xs text-ink" role="dialog" aria-label="Shared document send preview">
      <p className="font-medium">Sending as {displayName}</p>
      <blockquote className="my-1 max-h-24 overflow-y-auto border-l-2 border-line pl-2 text-muted">{quote}</blockquote>
      <div className="flex gap-2">
        <Button size="sm" disabled={sending} onClick={onSend}>Send to agent</Button>
        <Button size="sm" variant="ghost" disabled={sending} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

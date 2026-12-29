import { useEffect, useRef, useState } from "react";
import type { SharedSketchId, SharedSketchSummary } from "@omp-ui/core/native-share-sketches";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../backend";
import { readImageFiles } from "../lib/clipboard-image";
import { useStore } from "../store";
import { Button, Label } from "./ui";

const NO_SHEETS: readonly SharedSketchSummary[] = [];

/** The host's shared sketches in the Multiplayer dialog (ADR-0117). */
export function SharedSketchesOwnerPanel({ tabId, onOpen }: { tabId: string; onOpen: () => void }) {
  const sheets = useStore((s) => s.sharedSketchesByTab[tabId]) ?? NO_SHEETS;
  const refresh = useStore((s) => s.refreshSharedSketches);
  const show = useStore((s) => s.showSharedSketch);
  const create = useStore((s) => s.createSharedSketch);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SharedSketchId | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh(tabId);
  }, [refresh, tabId]);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(displayMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const start = async (picture: ImageAttachment | null): Promise<void> => {
    await create(tabId, picture);
    onOpen();
  };

  return (
    <div className="flex flex-col gap-2 rounded border border-line bg-raised px-3 py-2.5 text-xs">
      <Label>Shared canvases</Label>
      <p className="text-ink-mid">Everyone in this session can see them. Collaborators can draw.</p>
      {sheets.map(({ sketchId, number }) => (
        <div key={sketchId} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-ink">Canvas {number}</span>
          <Button
            size="xs"
            onClick={() => {
              show(tabId, sketchId);
              onOpen();
            }}
          >
            Open
          </Button>
          <Button
            size="xs"
            tone={deleting === sketchId ? "rose" : "neutral"}
            disabled={busy}
            onClick={() => {
              if (deleting === sketchId) void run(() => backend.sharedSketchRemove(tabId, sketchId));
              else setDeleting(sketchId);
            }}
          >
            {deleting === sketchId ? "Delete for everyone" : "Delete"}
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="xs" disabled={busy} onClick={() => void run(() => start(null))}>
          Blank canvas
        </Button>
        <Button size="xs" disabled={busy} onClick={() => file.current?.click()}>
          From image…
        </Button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          aria-label="Image for a shared canvas"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void run(async () => {
              const { images, rejected } = await readImageFiles(files);
              if (images[0] !== undefined) await start(images[0]);
              else if (rejected[0] !== undefined) throw new Error(rejected[0]);
            });
          }}
        />
      </div>
      {error !== null && (
        <p role="alert" className="text-rose">
          {error}
        </p>
      )}
    </div>
  );
}

import { useShallow } from "zustand/react/shallow";
import type { FileLinkTarget } from "../../lib/file-links";
import { findOwner, sessionCwd, useStore } from "../../store";
import { InlineMediaCard } from "./InlineMediaCard";

export interface InlineMediaCardsProps {
  tabId: string;
  targets: readonly FileLinkTarget[];
}

/**
 * Variant 2 inline media grid under settled assistant prose (#1756/#1757).
 * Video cards span the full row; every card owns its own load and blob URL.
 */
export function InlineMediaCards({ tabId, targets }: InlineMediaCardsProps) {
  const { cwd, instanceId } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      const rec = owner?.record;
      return {
        cwd: sessionCwd(rec),
        instanceId: owner?.instanceId ?? null,
      };
    }),
  );
  if (targets.length === 0) return null;
  return (
    <div className="inline-media-container">
      <div
        className="grid min-w-0 grid-cols-1 gap-2 min-[680px]:grid-cols-2"
        role="list"
        aria-label="Inline media previews"
        data-inline-media
      >
        {targets.map((target) => (
          <InlineMediaCard
            key={`${target.scope}:${target.path}`}
            tabId={tabId}
            cwd={cwd}
            instanceId={instanceId}
            target={target}
          />
        ))}
      </div>
    </div>
  );
}

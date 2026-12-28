import { managedShareDisclosure, type ManagedShareProviderKind } from "@omp-ui/core/managed-share";
import { ShieldAlert, X } from "lucide-react";

interface ManagedShareDisclosureModalProps {
  provider: ManagedShareProviderKind;
  relayUrl: string;
  needsCloudflaredDownload: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ManagedShareDisclosureModal({
  provider,
  relayUrl,
  needsCloudflaredDownload,
  busy = false,
  onConfirm,
  onCancel,
}: ManagedShareDisclosureModalProps) {
  const copy = managedShareDisclosure(provider, relayUrl, needsCloudflaredDownload);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div className="w-full max-w-lg rounded-xl border border-hairline bg-surface-1 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-hairline">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
            <h3 className="text-sm font-medium text-ink truncate">{copy.title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="p-1 rounded hover:bg-surface-2 text-ink-3 hover:text-ink"
            aria-label="Close disclosure"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-3 space-y-2.5 text-xs text-ink-2">
          <div>
            <div className="font-medium text-ink">Operator</div>
            <p className="mt-0.5 leading-relaxed">{copy.operator}</p>
          </div>
          <div>
            <div className="font-medium text-ink">Trust boundary</div>
            <p className="mt-0.5 leading-relaxed">{copy.trustBoundary}</p>
          </div>
          <div>
            <div className="font-medium text-ink">Data exposure</div>
            <p className="mt-0.5 leading-relaxed">{copy.dataExposure}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="font-medium text-ink">Cost</div>
              <p className="mt-0.5 leading-relaxed">{copy.cost}</p>
            </div>
            <div>
              <div className="font-medium text-ink">Lifetime</div>
              <p className="mt-0.5 leading-relaxed">{copy.lifetime}</p>
            </div>
          </div>

          {copy.binaryDownloadNote && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-ink">
              <div className="font-medium">Binary download notice</div>
              <p className="mt-0.5 text-ink-2 leading-relaxed">{copy.binaryDownloadNote}</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-hairline bg-surface-2/40">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-xs border border-hairline text-ink-2 hover:text-ink hover:bg-surface-2"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            {copy.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

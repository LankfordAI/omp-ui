import { useId } from "react";
import { managedShareDisclosure, type ManagedShareProviderKind } from "@omp-ui/core/managed-share";
import { ShieldAlert } from "lucide-react";
import { Button, IconButton, IconClose, Modal } from "./ui";

interface ManagedShareDisclosureModalProps {
  provider: ManagedShareProviderKind;
  targetOrigin: string;
  needsCloudflaredDownload: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ManagedShareDisclosureModal({
  provider,
  targetOrigin,
  needsCloudflaredDownload,
  busy = false,
  onConfirm,
  onCancel,
}: ManagedShareDisclosureModalProps) {
  const titleId = useId();
  const copy = managedShareDisclosure(provider, targetOrigin, needsCloudflaredDownload);

  return (
    <Modal
      onClose={busy ? undefined : onCancel}
      labelledBy={titleId}
      width="w-[32rem]"
      mobile="dialog"
      className="flex flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert className="size-4 shrink-0 text-copper" aria-hidden />
          <h3 id={titleId} className="truncate text-sm font-semibold text-ink">
            {copy.title}
          </h3>
        </div>
        <IconButton label="Close disclosure" onClick={onCancel} disabled={busy}>
          <IconClose />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-xs text-ink-dim">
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
          <div className="rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-ink">
            <div className="font-medium">Binary download notice</div>
            <p className="mt-0.5 leading-relaxed text-ink-mid">{copy.binaryDownloadNote}</p>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="solid" onClick={onConfirm} disabled={busy}>
          {copy.confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

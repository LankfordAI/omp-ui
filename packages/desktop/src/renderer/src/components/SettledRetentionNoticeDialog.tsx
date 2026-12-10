import { useId } from "react";
import {
  SETTLED_RETENTION_DAY_MS,
  SETTLED_RETENTION_DEFAULT_DAYS,
} from "@omp-ui/core/settled-retention-constants";
import { useStore } from "../store";
import { Button, Modal } from "./ui";

/**
 * One-time upgrade notice explaining automatic pruning of old Settled owned
 * sessions (issue #1702). Shown once on desktop upgrades that already have
 * settled history; fresh installs and zero-settled upgrades never see it.
 */
export function SettledRetentionNoticeDialog() {
  const titleId = useId();
  const state = useStore((s) => s.state);
  const dismiss = useStore((s) => s.dismissSettledRetentionNotice);
  const setSettledRetentionDays = useStore((s) => s.setSettledRetentionDays);
  const openSettings = useStore((s) => s.openSettings);

  const days = state?.settledRetentionDays ?? SETTLED_RETENTION_DEFAULT_DAYS;
  const graceFloorMs = state?.settledRetentionGraceFloorMs ?? null;
  const graceEndMs =
    graceFloorMs !== null ? graceFloorMs + days * SETTLED_RETENTION_DAY_MS : null;
  const formattedDate =
    graceEndMs !== null
      ? new Date(graceEndMs).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;

  return (
    <Modal onClose={dismiss} width="w-[30rem]" labelledBy={titleId}>
      <div className="border-b border-line px-5 pb-4 pt-5">
        <h2 id={titleId} className="font-display text-xl font-semibold tracking-tight text-ink">
          Settled sessions now auto-prune
        </h2>
      </div>
      <div className="space-y-3 px-5 py-4 text-sm text-ink-mid">
        <p>
          Settled sessions are now automatically removed after {days}{" "}
          {days === 1 ? "day" : "days"} so the Settled list stays manageable.
        </p>
        {formattedDate !== null && (
          <p>
            Your existing settled sessions have a {days}-day grace period and will not be pruned
            before <span className="font-medium text-ink">{formattedDate}</span>.
          </p>
        )}
        <p className="text-xs text-ink-dim">
          {"Pinned sessions, sessions with scheduled prompts, and sessions with uncommitted worktree changes are never removed. You can change the retention window or turn this off anytime in Settings."}
        </p>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
        <Button
          variant="ghost"
          onClick={() => {
            void setSettledRetentionDays(null);
            dismiss();
          }}
        >
          Turn off
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            dismiss();
            openSettings("sessions", "lifecycle", "settled-retention");
          }}
        >
          Open settings
        </Button>
        <Button variant="solid" onClick={dismiss}>
          Got it
        </Button>
      </div>
    </Modal>
  );
}

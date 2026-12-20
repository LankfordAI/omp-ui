import { useStore } from "../../store";
import { Button } from "../ui";

export function RemoteTerminalPlaceholder({
  tabId,
  title,
  hostLabel,
  onBack,
}: {
  tabId: string;
  title: string;
  hostLabel: string | null;
  onBack: () => void;
}) {
  const switchMode = useStore((s) => s.switchMode);
  const canSwitch = useStore((s) => {
    const tab = s.tabs.find((t) => t.tabId === tabId);
    return tab != null && tab.mode === "pty" && !s.exited[tabId];
  });

  return (
    <div
      data-testid="remote-terminal-placeholder"
      className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <div className="max-w-sm space-y-2">
        <div className="chrome-label text-ink-dim">Desktop terminal tab</div>
        <h2 className="text-base font-medium text-ink [overflow-wrap:anywhere]">{title}</h2>
        {hostLabel && (
          <p className="text-xs text-ink-dim">Host: {hostLabel}</p>
        )}
        <p className="text-sm text-ink-mid">
          Interactive PTY terminal tabs stay on desktop. Your running terminal is untouched.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {canSwitch && (
          <Button
            variant="solid"
            className="min-h-11 px-4"
            onClick={() => void switchMode(tabId, "rpc-ui")}
          >
            Switch to native mode
          </Button>
        )}
        <Button
          variant="ghost"
          className="min-h-11 px-4"
          onClick={onBack}
        >
          Back to Triage
        </Button>
      </div>
    </div>
  );
}

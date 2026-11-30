import { MIN_SUPPORTED_OMP } from "@omp-ui/core/harness-floor";
import type { AppUpdateState, OmpUpdateState, UpdateTrain } from "@omp-ui/core/types";
import { useStore } from "../../store";
import { AppUpdateRestartAction } from "../AppUpdateCard";
import { Button, ChoiceCapsule, Panel, Switch } from "../ui";

function appStatusLine(u: AppUpdateState): string {
  switch (u.status) {
    case "available":
      return `${u.latestVersion ?? "A newer release"} available`;
    case "downloading":
      return `Downloading ${u.latestVersion ?? ""}…`;
    case "downloaded":
      return `${u.latestVersion ?? "Update"} downloaded` + (u.installOnQuit ? " — installs on quit" : "");
    case "installing":
      return `Applying ${u.latestVersion ?? "update"}…`;
    case "up-to-date":
      return "Up to date";
    case "checking":
      return "Checking…";
    case "disabled":
      return "omp-ui checks disabled in this build — omp binary updates are independent";
    case "error":
      return u.error?.message ?? "Update check failed";
    default:
      return "No check has run yet";
  }
}

function ompStatusLine(u: OmpUpdateState): string {
  switch (u.status) {
    case "missing":
      return "Not installed";
    case "available":
      return u.belowMinimum
        ? `Needs omp ${MIN_SUPPORTED_OMP} or later`
        : `${u.latestVersion ?? "A newer release"} available`;
    case "downloading":
      return `Installing ${u.latestVersion ?? ""}…`;
    case "installed":
      return `${u.latestVersion ?? "Update"} installed — new sessions use it`;
    case "up-to-date":
      return "Up to date";
    case "checking":
      return "Checking…";
    case "error":
      return u.error?.message ?? "Update check failed";
    default:
      return "No check has run yet";
  }
}

function ompVersionLine(u: OmpUpdateState): string {
  if (u.installedVersion !== null) return u.installedVersion;
  if (u.status === "missing") return "Not installed";
  if (u.installPath !== null) return "Unknown version";
  if (u.status === "checking") return "—";
  return "Not installed";
}

export function UpdatesPage() {
  const state = useStore((s) => s.state);
  const appUpdate = useStore((s) => s.appUpdate);
  const ompUpdate = useStore((s) => s.ompUpdate);
  const setAppUpdateCheckOnLaunch = useStore(
    (s) => s.setAppUpdateCheckOnLaunch,
  );
  const setAppUpdateTrain = useStore((s) => s.setAppUpdateTrain);
  const setOmpUpdateCheckOnLaunch = useStore(
    (s) => s.setOmpUpdateCheckOnLaunch,
  );
  const setOmpAutoUpgrade = useStore((s) => s.setOmpAutoUpgrade);
  const clearDismissedAppUpdate = useStore((s) => s.clearDismissedAppUpdate);
  const clearDismissedOmpUpdate = useStore((s) => s.clearDismissedOmpUpdate);
  const checkAppUpdate = useStore((s) => s.checkAppUpdate);
  const checkOmpUpdate = useStore((s) => s.checkOmpUpdate);
  const downloadOmpUpdate = useStore((s) => s.downloadOmpUpdate);
  const downloadAppUpdate = useStore((s) => s.downloadAppUpdate);

  const setAppUpdateInstallOnQuit = useStore(
    (s) => s.setAppUpdateInstallOnQuit,
  );
  const showAppUpdateDownload = useStore((s) => s.showAppUpdateDownload);
  const openAppUpdateReleaseNotes = useStore(
    (s) => s.openAppUpdateReleaseNotes,
  );

  // Clear THEN check, so the card reappears immediately if an offer stands.
  const reofferApp = (): void => {
    void clearDismissedAppUpdate().then(() => checkAppUpdate());
  };
  const reofferOmp = (): void => {
    void clearDismissedOmpUpdate().then(() => checkOmpUpdate());
  };

  return (
    <div className="space-y-3 px-4 py-3">
      <Panel className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">omp-ui</p>
            <p className="mt-0.5 font-mono text-xs text-ink-mid tabular-nums">
              {appUpdate.currentVersion ?? "Unversioned build"}
            </p>
            <p className="mt-0.5 text-xs text-ink-dim">
              {appStatusLine(appUpdate)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* The update card's primary action mirrored (issue #89): a check
                that answers "available" here must not require closing
                Settings to reach the corner card — and the downloaded
                follow-through finishes the install without leaving either. */}
            {appUpdate.status === "available" &&
              (appUpdate.format === "unknown" ? (
                <Button
                  size="xs"
                  variant="solid"
                  onClick={() => void openAppUpdateReleaseNotes()}
                >
                  View release
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="solid"
                  onClick={() => void downloadAppUpdate()}
                >
                  {appUpdate.format === "appimage" ||
                  appUpdate.format === "nsis" ||
                  appUpdate.format === "maczip"
                    ? "Update"
                    : "Download"}
                </Button>
              ))}
            {appUpdate.status === "error" && appUpdate.error?.kind === "unreadable" && (
              <Button
                size="xs"
                variant="solid"
                onClick={() => void openAppUpdateReleaseNotes()}
              >
                View release
              </Button>
            )}
            {appUpdate.status === "downloaded" &&
              (appUpdate.format === "appimage" ||
              appUpdate.format === "nsis" ||
              appUpdate.format === "maczip" ? (
                <>
                  <AppUpdateRestartAction size="xs" />
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void setAppUpdateInstallOnQuit(!appUpdate.installOnQuit)
                    }
                  >
                    {appUpdate.installOnQuit
                      ? "Undo install on quit"
                      : "Install when I quit"}
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="solid"
                  onClick={() => void showAppUpdateDownload()}
                >
                  Show in folder
                </Button>
              ))}
            <Button
              size="xs"
              disabled={appUpdate.status === "installing"}
              onClick={() => void checkAppUpdate()}
            >
              Check now
            </Button>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-sm text-ink-mid">Update train</span>
          <ChoiceCapsule
            label="Update train"
            value={state?.appUpdateTrain ?? "stable"}
            options={[
              { value: "stable", label: "Stable" },
              { value: "nightly", label: "Nightly" },
            ]}
            onChange={(value) => void setAppUpdateTrain(value as UpdateTrain)}
            optionClassName="tab-label px-2"
          />
        </div>
        <p className="mt-1 text-sm text-ink-dim">Nightly follows the trunk (a rolling prerelease built on demand) plus any newer stable release — expect rough edges. The Windows nightly is the unsigned preview build. Switching back to stable returns you to the latest stable release.</p>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-sm text-ink-mid">Check on launch</span>
          <Switch
            on={state?.appUpdateCheckOnLaunch ?? true}
            onChange={(next) => void setAppUpdateCheckOnLaunch(next)}
            label="Check for omp-ui updates on launch"
          />
        </div>
        {typeof state?.dismissedAppUpdateVersion === "string" && (
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-xs text-ink-mid">
              {`Dismissed: ${state.dismissedAppUpdateVersion}`}
            </span>
            <Button size="xs" variant="ghost" onClick={reofferApp}>
              Re-offer
            </Button>
          </div>
        )}
      </Panel>

      <Panel className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">omp binary</p>
            <p className="mt-0.5 font-mono text-xs text-ink-mid tabular-nums">
              {ompVersionLine(ompUpdate)}
            </p>
            <p className="mt-0.5 text-xs text-ink-dim">
              {ompStatusLine(ompUpdate)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* The same install OmpUpdateCard.tsx offers — reachable here
                because a user whose omp is missing has no card to click once
                they dismiss it. The available-update action joins it for the
                same reason (issue #89). */}
            {ompUpdate.status === "available" && (
              <Button
                size="xs"
                variant="solid"
                onClick={() => void downloadOmpUpdate()}
              >
                Update now
              </Button>
            )}
            {ompUpdate.status === "missing" && (
              <Button
                size="xs"
                variant="solid"
                onClick={() => void downloadOmpUpdate()}
              >
                Install
              </Button>
            )}
            <Button size="xs" onClick={() => void checkOmpUpdate()}>
              Check now
            </Button>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-sm text-ink-mid">Check on launch</span>
          <Switch
            on={state?.ompUpdateCheckOnLaunch ?? true}
            onChange={(next) => void setOmpUpdateCheckOnLaunch(next)}
            label="Check for omp updates on launch"
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-sm text-ink-mid" title="When the installed omp is older than omp-ui requires, the launch check downloads and installs the latest version automatically. Running sessions keep their binary. Optional updates still wait for a click.">
            Auto-upgrade
          </span>
          <Switch
            on={state?.ompAutoUpgrade ?? true}
            onChange={(next) => void setOmpAutoUpgrade(next)}
            label="Auto-upgrade omp when it is below the required version"
          />
        </div>
        {typeof state?.dismissedOmpUpdateVersion === "string" && (
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-xs text-ink-mid">
              {`Dismissed: ${state.dismissedOmpUpdateVersion}`}
            </span>
            <Button size="xs" variant="ghost" onClick={reofferOmp}>
              Re-offer
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

export function UpdatesFooter() {
  // Auto-download is deliberately absent: both download paths end in an
  // installer launch or an app restart.
  return <p>Downloads always need a click.</p>;
}

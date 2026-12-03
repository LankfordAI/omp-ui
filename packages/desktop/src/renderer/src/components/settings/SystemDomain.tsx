import { OMP_TELEMETRY_EXPORT_KEY } from "@omp-ui/core/omp-settings-keys";
import { desktopPaneMedia } from "../../backend";
import { useStore } from "../../store";
import { Label, Switch } from "../ui";
import { AboutPage } from "./AboutPage";
import { AdvancedPage } from "./AdvancedPage";
import { ompEntriesByKey, type DomainViewContext } from "./omp-helpers";
import { PrivacyRow } from "./ProvidersPage";
import { Row } from "./rows";
import { UpdatesPage } from "./UpdatesPage";

export function SystemDomain({ ctx }: { ctx: DomainViewContext }) {
  const state = useStore((s) => s.state);
  const setTelemetryModelsEnabled = useStore((s) => s.setTelemetryModelsEnabled);
  const setTelemetryThemesEnabled = useStore((s) => s.setTelemetryThemesEnabled);
  const byKey = ompEntriesByKey(ctx.load);
  const otlpEntry = byKey.get(OMP_TELEMETRY_EXPORT_KEY);

  if (ctx.subTab === "privacy") {
    return (
      <div className="divide-y divide-line-soft px-4 pb-3">
        <section
          data-setting-id="privacy-telemetry"
          className="py-4"
          aria-labelledby="usage-telemetry-heading"
        >
          <h3 id="usage-telemetry-heading" className="text-sm font-medium text-ink">
            Privacy / Usage telemetry
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-dim">
            Packaged builds automatically report basic hourly activity to PostHog US; there is no in-app opt-out. Reports use a random installation ID, app version, OS family, architecture, and release channel. PostHog derives your country from the connecting IP address; the address itself is discarded. Model/provider usage below is on by default and can be switched off. No content, paths, or credentials are sent; unknown or private model/provider identifiers are bucketed as custom/other. Model history from before sharing starts or while it is off is never backfilled. Telemetry is disabled in development and is separate from OMP Telemetry export.
          </p>
          <Row
            title="Basic app activity (required)"
            hint="Automatically sends one activity event per UTC hour while the desktop window is foregrounded, without backfilling past activity. This is not a count of background-process uptime or exact people."
          >
            {null}
          </Row>
          <Row
            title="Share hourly model/provider usage"
            hint="On by default; switch off to opt out. Sends public model/provider request and token aggregates after each UTC hour closes. Checks run every minute; Stats freshness can delay delivery, and later launches catch up. Turning this off does not stop basic app activity reporting."
          >
            <Switch
              on={state?.telemetryModelsEnabled ?? true}
              onChange={(next) => void setTelemetryModelsEnabled(next)}
              label="Share hourly model/provider usage"
            />
          </Row>
          {desktopPaneMedia !== null && typeof state?.telemetryThemesEnabled === "boolean" && (
            <Row
              title="Share theme usage"
              hint="On by default. In packaged desktop builds, shares the built-in or official repository theme in use, at most once per foreground hour, with the same installation ID as basic activity. Other themes are grouped without names or files. Turning this off stops future theme reports without changing other telemetry."
            >
              <Switch
                on={state.telemetryThemesEnabled}
                onChange={(next) => void setTelemetryThemesEnabled(next)}
                label="Share theme usage"
              />
            </Row>
          )}
        </section>

        {otlpEntry !== undefined && (
          <section data-setting-id={`omp:${OMP_TELEMETRY_EXPORT_KEY}`} className="py-3">
            <Label>OMP telemetry export</Label>
            <PrivacyRow
              entry={otlpEntry}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </section>
        )}
      </div>
    );
  }

  if (ctx.subTab === "advanced") {
    return (
      <div data-setting-id="advanced">
        <AdvancedPage />
      </div>
    );
  }

  // Updates & About
  return (
    <div className="divide-y divide-line-soft">
      <div data-setting-id="updates">
        <UpdatesPage />
      </div>
      <div data-setting-id="about">
        <AboutPage load={ctx.load} />
      </div>
    </div>
  );
}

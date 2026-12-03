import type { DomainViewContext } from "./omp-helpers";
import { RemoteInstancesPage } from "./RemoteInstancesPage";
import { RemotePage } from "./RemotePage";
import { WebhooksPage } from "./WebhooksPage";

export function NetworkDomain({ ctx }: { ctx: DomainViewContext }) {
  if (ctx.subTab === "remote-instances") {
    return (
      <div data-setting-id="remote-instances">
        <RemoteInstancesPage />
      </div>
    );
  }

  if (ctx.subTab === "webhooks") {
    return (
      <div data-setting-id="webhooks">
        <WebhooksPage />
      </div>
    );
  }

  return (
    <div data-setting-id="remote-access">
      <RemotePage />
    </div>
  );
}

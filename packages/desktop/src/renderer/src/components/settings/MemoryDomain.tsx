import { KnowledgeHomeSection } from "../KnowledgeHomeSection";
import { KnowledgeVaultPage } from "./KnowledgeVaultPage";
import { MemoryPage } from "./MemoryPage";
import type { DomainViewContext } from "./omp-helpers";

export function MemoryDomain({ ctx }: { ctx: DomainViewContext }) {
  if (ctx.scope === "project") {
    if (ctx.project === null) return null;
    return (
      <div data-setting-id="project-knowledge">
        <KnowledgeHomeSection project={ctx.project} instanceId={ctx.instanceId} />
      </div>
    );
  }

  if (ctx.subTab === "vault") {
    return (
      <div data-setting-id="knowledge-vault">
        <KnowledgeVaultPage />
      </div>
    );
  }

  return (
    <MemoryPage
      load={ctx.load}
      projectCwd={ctx.projectCwd}
      pendingKey={ctx.pendingKey}
      writeError={ctx.writeError}
      commit={ctx.commit}
      retry={ctx.retry}
      overviewRevision={ctx.revision}
    />
  );
}

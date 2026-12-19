import type { AgentProposalDraft } from "@omp-ui/core/agents/agent-tool-args";

/**
 * The RAM bridge between `omp-ui_agents_propose_create` and the New agent
 * dialog. One live draft per tab; a second propose call replaces it. Nothing
 * here touches SQLite: proposals die with the app, and only the human's
 * Create in the dialog ever persists an agent.
 */
export class AgentProposalRegistry {
  private readonly drafts = new Map<string, AgentProposalDraft>();

  /** Stage a create proposal for the tab; replaces any earlier draft. */
  stage(tabId: string, draft: AgentProposalDraft): void {
    this.drafts.set(tabId, draft);
  }

  /** Consume the staged draft; the dialog-open path is the only taker. */
  take(tabId: string): AgentProposalDraft | null {
    const draft = this.drafts.get(tabId) ?? null;
    this.drafts.delete(tabId);
    return draft;
  }

  /** Read the staged draft without consuming it (state rebuilds, tests). */
  peek(tabId: string): AgentProposalDraft | null {
    return this.drafts.get(tabId) ?? null;
  }

  /** Drop the staged draft (dialog cancel, session exit). */
  forget(tabId: string): void {
    this.drafts.delete(tabId);
  }

  /** Every staged draft, for state rebuilds; never mutates. */
  all(): Array<[string, AgentProposalDraft]> {
    return [...this.drafts.entries()];
  }
}

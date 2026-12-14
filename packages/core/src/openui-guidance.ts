import { isOutsideSenderKind, type FleetRequester } from "./fleet";

/**
 * Proactive OpenUI guidance (#1597, ADR-0106, ADR-0108): pure eligibility and
 * text composition for the `openUi` section of the standing guidance bridge.
 * Tells human-facing interactive native sessions when to reach for
 * `omp-ui_render_ui` proactively instead of Markdown tables or long prose
 * walls, calibrated to Chat vs. Project posture.
 *
 * Armed on every interactive native spawn; skipped on unattended or
 * machine-consumed sessions (agent fleet children, routines, webhooks, MCP
 * senders, non-coordinator swarm workers).
 */

export const OPENUI_GUIDANCE_TEXT_MAX = 2_000;

export type OpenUiGuidanceKind = "chat" | "project";

export interface OpenUiGuidanceEligibility {
  /** Resolved `renderUi` host-tool toggle at spawn (#1740). */
  renderUi: boolean;
  chat: boolean;
  /** `record.fleet?.requestedBy.kind ?? null` */
  requestedByKind: FleetRequester["kind"] | null;
  /** `record.routine !== null` */
  routine: boolean;
  /** `record.swarm != null && record.swarm.role !== "coordinator"` */
  swarmMember: boolean;
}

/**
 * Pure predicate deciding whether a native session receives proactive OpenUI
 * standing guidance. Unattended / machine-consumed sessions skip it so they do
 * not emit transcript cards nobody views (the tool itself stays registered for
 * explicit prompts). When `renderUi` is false, guidance is never armed.
 */
export function shouldArmOpenUiGuidance(input: OpenUiGuidanceEligibility): boolean {
  if (!input.renderUi) return false;
  if (input.chat) return true;
  if (input.routine) return false;
  if (input.swarmMember) return false;
  if (input.requestedByKind === "agent") return false;
  if (isOutsideSenderKind(input.requestedByKind)) return false;
  return true;
}

const OPENING = "omp-ui OpenUI guidance.";

const SHARED_RULES_WITH_HTML =
  "Read omp-ui://openui/spec before your first call; do not repeat card contents in prose; " +
  "use omp-ui_render_html for custom HTML/Canvas/SVG prototypes and managed Artifacts; follow plan-file rules for plans.";

const SHARED_RULES_WITHOUT_HTML =
  "Read omp-ui://openui/spec before your first call; do not repeat card contents in prose; " +
  "follow plan-file rules for plans.";

const CHAT_POSTURE =
  "Prefer omp-ui_render_ui by default for comparisons, option summaries, KPIs, charts, tables, itineraries, forms, or clickable @ToAssistant follow-ups instead of Markdown tables or long prose lists; " +
  "use plain text only for quick replies or pure prose.";

const PROJECT_POSTURE =
  "Reach for omp-ui_render_ui proactively for metrics, benchmarks, charts, multi-option comparisons, status dashboards, structured tables (3+ rows), checklists, or interactive next steps instead of Markdown tables or dense prose; " +
  "stay in plain text for short replies, code edits, diffs, file-and-line answers, and diagnostics.";

/**
 * Model-facing guidance calibrated to Chat vs. Project sessions. Always stays
 * well within OPENUI_GUIDANCE_TEXT_MAX.
 */
export function openUiGuidance(
  kind: OpenUiGuidanceKind,
  opts?: { renderHtml?: boolean },
): string {
  const posture = kind === "chat" ? CHAT_POSTURE : PROJECT_POSTURE;
  const rules = opts?.renderHtml === false ? SHARED_RULES_WITHOUT_HTML : SHARED_RULES_WITH_HTML;
  return `${OPENING} ${posture} ${rules}`;
}

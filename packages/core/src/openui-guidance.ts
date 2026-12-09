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
 * explicit prompts).
 */
export function shouldArmOpenUiGuidance(input: OpenUiGuidanceEligibility): boolean {
  if (input.chat) return true;
  if (input.routine) return false;
  if (input.swarmMember) return false;
  if (input.requestedByKind === "agent") return false;
  if (isOutsideSenderKind(input.requestedByKind)) return false;
  return true;
}

const OPENING = "omp-ui OpenUI guidance.";

const SHARED_RULES =
  "Before your first omp-ui_render_ui call in a session, read omp-ui://openui/spec once for component signatures and syntax. " +
  "Do not repeat a card's contents in surrounding prose: add at most a brief lead-in or takeaway outside the card. " +
  "Reserve omp-ui_render_html for explicit Artifact requests or custom HTML/Canvas/SVG visuals that OpenUI components cannot express. " +
  "If the user explicitly asks for a plan document, follow the session's plan-file instructions instead of rendering the plan as an OpenUI card.";

const CHAT_POSTURE =
  "Prefer omp-ui_render_ui by default whenever an answer benefits from visual or interactive structure — " +
  "comparisons, summaries of multiple options or items, KPIs and metrics, charts and trends, structured tables, " +
  "step-by-step guides, itineraries, forms, or clickable @ToAssistant follow-ups — instead of Markdown tables or long prose lists. " +
  "Use plain text only for quick one-line answers, casual back-and-forth, or pure prose.";

const PROJECT_POSTURE =
  "Reach for omp-ui_render_ui proactively whenever your answer presents metrics, benchmarks, charts, multi-option tradeoff comparisons, " +
  "audit/status dashboards, structured tables (3+ rows or multiple attributes), checklists, or interactive next-step choices — " +
  "instead of Markdown tables or dense text summaries. " +
  "Stay in plain text for short replies, code edits, diffs, file-and-line answers, and terminal diagnostics.";

/**
 * Model-facing guidance calibrated to Chat vs. Project sessions. Always stays
 * well within OPENUI_GUIDANCE_TEXT_MAX.
 */
export function openUiGuidance(kind: OpenUiGuidanceKind): string {
  const posture = kind === "chat" ? CHAT_POSTURE : PROJECT_POSTURE;
  return `${OPENING} ${posture} ${SHARED_RULES}`;
}

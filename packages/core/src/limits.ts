// The provider-limits wire contract. Pure — zero imports — because the
// renderer imports it directly via the @omp-ui/core/limits subpath, exactly
// like advisor-stats.ts. The generating half (which writes the extension
// file) lives in limits-extension.ts and consumes these same constants, so
// the two sides of the channel can never drift.

/**
 * `setStatus` key carrying the JSON rate-window snapshot. Routed, never
 * rendered raw.
 *
 * omp's rpc surface reports no quota state (issue #673: no `get_state`
 * field, no rpc command, no frame). The generated extension reads the root
 * `AgentSession.fetchUsageReports()` — the same surface `/usage` and the
 * TUI status line use — and publishes the reduced view over this key.
 */
export const LIMITS_STATUS_KEY = "omp-ui:limits";

/** Slash command the renderer sends to pull a fresh rate-window snapshot. */
export const LIMITS_COMMAND = "omp-ui-limits";

/** One provider rate window, e.g. Anthropic's rolling 5-hour cap. */
export interface LimitsWindow {
  /** Stable bucket id from omp's scope, e.g. "anthropic:5h"; fallback label when absent. */
  id: string;
  /** omp's display label for the window ("5 hour", "week", …). */
  label: string;
  /** 0–100 percent used, null when the provider reported only a reset time or amount. */
  percent: number | null;
  /** Absolute wall-clock reset, ms epoch; null when unknown. */
  resetsAtMs: number | null;
  /** Optional metered usage amount (e.g. Neuralwatt kWh or USD). */
  used?: number;
  /** Optional metered limit amount. */
  limit?: number;
  /** Optional remaining amount (e.g. Neuralwatt API credits in USD). */
  remaining?: number;
  /** Optional unit label ("kwh", "usd", etc.). */
  unit?: string;
  /** Optional limit status ("ok" | "warning" | "exhausted"). */
  status?: "ok" | "warning" | "exhausted";
  /** Optional per-window notes (e.g. Neuralwatt 14-day sparkline strip). */
  notes?: string[];
}

/** One quota-limited credential in a provider's retry-after pool (omp >= 19.4.2). */
export interface QuotaLimitedAccount {
  /** Human-readable account label (email, accountId, or fallback credential index). */
  label: string;
  /** Absolute wall-clock reset, ms epoch; null when unknown. */
  resetsAtMs: number | null;
}

export type CreditFunding = "included" | "credits" | "blocked" | "unknown";

/** Purchased provider credits (omp 19.8.16+, Codex). Credit units, not USD; separate from saved resets. */
export interface PurchasedCredits {
  /** Exact decimal string from the provider; null when unknown (not zero). */
  balance: string | null;
  unlimited: boolean;
  /** An overage or workspace spend cap stops credits from paying. */
  capReached: boolean;
  /** What pays for the account's next request. */
  funding: CreditFunding;
}

/** Aggregated retry-after exhaustion across a provider's stored credentials. */
export interface QuotaLimitedSummary {
  /** Count of stored accounts currently exhausted for the active model/provider. */
  limited: number;
  /** Total stored accounts carrying retry-after entries for this provider. */
  total: number;
  /** Soonest future reset time across limited accounts, ms epoch; null when none is in the future. */
  resetsAtMs: number | null;
  /** Limited accounts sorted by soonest reset time then label. */
  accounts: QuotaLimitedAccount[];
}

/**
 * The stable limits wire view. The windows describe the provider the
 * session's model resolves to; per-account matrices stay in omp's `/usage`.
 */
export interface LimitsView {
  /** True when the extension reached the session and read usage at all. */
  available: boolean;
  /** Populated when the extension could not read omp's surface. */
  unavailable?: string;
  /** Provider the snapshot describes; null until a model is resolved. */
  provider: string | null;
  windows: LimitsWindow[];
  /** Banked provider rate-limit resets (Anthropic/Codex "reset credits"); 0 unknown-or-none. */
  bankedResets: number;
  /**
   * The selected report's paid-plan label (omp ≥ 19 publishes
   * `metadata.subscriptionPlan`, e.g. "Max 20x"). Absent when the report
   * carries no plan — never inferred, never borrowed from another account.
   */
  subscriptionPlan?: string;
  /**
   * Quota-limited account summary across stored credentials when omp's
   * synthetic retry-after reports mark one or more accounts exhausted.
   */
  quotaLimited?: QuotaLimitedSummary;
  /** Optional report-level notes (e.g. Neuralwatt monthly metered cost & kWh). */
  notes?: string[];
  /** Purchased provider credits (omp 19.8.16+, Codex). */
  credits?: PurchasedCredits;
  /** Wall-clock ms of the snapshot; the HUD renders staleness from this. */
  fetchedAtMs: number;
}

/** Parses the JSON published on {@link LIMITS_STATUS_KEY}; null when malformed. */
export function parseLimits(text: string | undefined): LimitsView | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record.available !== true) {
    // An unavailable publisher still carries the reason to show.
    if (typeof record.unavailable === "string") {
      return { available: false, unavailable: record.unavailable, provider: null, windows: [], bankedResets: 0, fetchedAtMs: 0 };
    }
    return null;
  }
  const quotaLimited = parseQuotaLimited(record.quotaLimited);
  const notes = parseNotes(record.notes);
  const credits = parseCredits(record.credits);
  return {
    available: true,
    provider: typeof record.provider === "string" ? record.provider : null,
    windows: Array.isArray(record.windows) ? record.windows.flatMap(parseWindow) : [],
    bankedResets:
      typeof record.bankedResets === "number" && Number.isFinite(record.bankedResets)
        ? Math.max(0, Math.floor(record.bankedResets))
        : 0,
    ...(typeof record.subscriptionPlan === "string" && record.subscriptionPlan.trim() !== ""
      ? { subscriptionPlan: record.subscriptionPlan.trim() }
      : {}),
    ...(quotaLimited !== undefined ? { quotaLimited } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(credits !== undefined ? { credits } : {}),
    fetchedAtMs:
      typeof record.fetchedAtMs === "number" && Number.isFinite(record.fetchedAtMs)
        ? record.fetchedAtMs
        : 0,
  };
}

const CREDIT_BALANCE_RE = /^-?\d+(?:\.\d+)?$/;

function parseCredits(value: unknown): PurchasedCredits | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const balance =
    typeof record.balance === "string" && CREDIT_BALANCE_RE.test(record.balance)
      ? record.balance
      : null;
  const unlimited = record.unlimited === true;
  const capReached = record.capReached === true;
  const funding: CreditFunding =
    record.funding === "included" ||
    record.funding === "credits" ||
    record.funding === "blocked" ||
    record.funding === "unknown"
      ? record.funding
      : "unknown";
  const hasNonzeroBalance = balance !== null && /[1-9]/.test(balance);
  if (
    record.hasCredits !== true &&
    !unlimited &&
    !capReached &&
    funding !== "credits" &&
    !hasNonzeroBalance
  ) {
    return undefined;
  }
  return { balance, unlimited, capReached, funding };
}

function parseNotes(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() !== "") {
      out.push(item);
      if (out.length >= 8) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * One wire entry → zero or one window. Non-finite numbers coerce to null;
 * a window with neither a percent, reset time, nor metered amount says nothing
 * (omp's own OK() rule) and drops, so the HUD never renders an empty row.
 */
function parseWindow(value: unknown): LimitsWindow[] {
  if (value === null || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  if (typeof record.label !== "string" || record.label === "") return [];
  const percent =
    typeof record.percent === "number" && Number.isFinite(record.percent) ? record.percent : null;
  const resetsAtMs =
    typeof record.resetsAtMs === "number" && Number.isFinite(record.resetsAtMs) ? record.resetsAtMs : null;
  const used = typeof record.used === "number" && Number.isFinite(record.used) ? record.used : undefined;
  const limit = typeof record.limit === "number" && Number.isFinite(record.limit) ? record.limit : undefined;
  const remaining =
    typeof record.remaining === "number" && Number.isFinite(record.remaining) ? record.remaining : undefined;
  if (percent === null && resetsAtMs === null && remaining === undefined && used === undefined) return [];
  const unit = typeof record.unit === "string" && record.unit.trim() !== "" ? record.unit.trim() : undefined;
  const status =
    record.status === "ok" || record.status === "warning" || record.status === "exhausted"
      ? record.status
      : undefined;
  const notes = parseNotes(record.notes);
  return [
    {
      id: typeof record.id === "string" && record.id !== "" ? record.id : record.label,
      label: record.label,
      percent,
      resetsAtMs,
      ...(used !== undefined ? { used } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      ...(unit !== undefined ? { unit } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(notes !== undefined ? { notes } : {}),
    },
  ];
}

/**
 * Parses the optional quota-limited pool summary. Requires a finite integer
 * `limited >= 1`; absent, malformed, or zero-limited payloads omit the field.
 */
function parseQuotaLimited(value: unknown): QuotaLimitedSummary | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.limited !== "number" ||
    !Number.isFinite(record.limited) ||
    !Number.isInteger(record.limited) ||
    record.limited < 1
  ) {
    return undefined;
  }
  const limited = record.limited;
  const rawTotal =
    typeof record.total === "number" && Number.isFinite(record.total) && Number.isInteger(record.total)
      ? record.total
      : limited;
  const total = Math.max(limited, rawTotal);
  const resetsAtMs =
    typeof record.resetsAtMs === "number" && Number.isFinite(record.resetsAtMs) ? record.resetsAtMs : null;
  const accounts: QuotaLimitedAccount[] = [];
  if (Array.isArray(record.accounts)) {
    for (const entry of record.accounts) {
      if (entry === null || typeof entry !== "object") continue;
      const acct = entry as Record<string, unknown>;
      if (typeof acct.label !== "string" || acct.label.trim() === "") continue;
      const acctReset =
        typeof acct.resetsAtMs === "number" && Number.isFinite(acct.resetsAtMs) ? acct.resetsAtMs : null;
      accounts.push({ label: acct.label, resetsAtMs: acctReset });
    }
  }
  return { limited, total, resetsAtMs, accounts };
}

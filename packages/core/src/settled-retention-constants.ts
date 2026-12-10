export const SETTLED_RETENTION_DEFAULT_DAYS = 30;
export const SETTLED_RETENTION_MIN_DAYS = 1;
export const SETTLED_RETENTION_MAX_DAYS = 3650;
export const SETTLED_RETENTION_DAY_MS = 24 * 60 * 60 * 1000;
export const SETTLED_RETENTION_SWEEP_MS = 6 * 60 * 60 * 1000;

export function isValidSettledRetentionDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SETTLED_RETENTION_MIN_DAYS &&
    value <= SETTLED_RETENTION_MAX_DAYS
  );
}

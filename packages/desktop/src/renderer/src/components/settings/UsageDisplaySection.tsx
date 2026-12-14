import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  DEFAULT_DISPLAY_USAGE_ITEMS,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS,
  DISPLAY_USAGE_ITEMS_KEY,
  DISPLAY_USAGE_SETTING_GROUP,
  type DisplayUsageItem,
} from "@omp-ui/core/omp-settings-keys";
import { Button, Label } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";

const TURN_ITEMS: readonly { key: DisplayUsageItem; label: string }[] = [
  { key: "turn.time", label: "Turn time" },
  { key: "turn.tokens", label: "Turn tokens" },
  { key: "turn.cost", label: "Turn cost" },
];

const REQUEST_ITEMS: readonly { key: DisplayUsageItem; label: string }[] = [
  { key: "request.stamp", label: "Request time" },
  { key: "request.delta", label: "Request delta" },
  { key: "request.duration", label: "Request duration" },
  { key: "request.input", label: "Request input" },
  { key: "request.output", label: "Request output" },
  { key: "request.cache", label: "Request cache" },
  { key: "request.ttft", label: "Request TTFT" },
  { key: "request.rate", label: "Request speed" },
  { key: "request.cost", label: "Request cost" },
];

const KNOWN_ITEM_SET: ReadonlySet<string> = new Set(DISPLAY_USAGE_ITEMS);

/**
 * The "Usage lines" section (omp 19.6.0, issue #1749): owns `display.usage.enabled`
 * and `display.usage.items`, which replace `display.showTokenUsage` with a master
 * switch and a 12-item selector (3 turn-footer items + 9 per-request items).
 *
 * Every commit to `display.usage.items` replaces the whole array and is built from
 * `globalValue` (never the effective `value`, ADR-0031), preserving any unknown
 * future items omp may introduce. Hidden when neither key is published (pre-19.6.0
 * binaries continue using `display.showTokenUsage` in the Display group).
 */
export function UsageDisplaySection({
  enabledEntry,
  itemsEntry,
  pendingKey,
  commit,
}: {
  enabledEntry: OmpSettingEntry | undefined;
  itemsEntry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  if (enabledEntry === undefined && itemsEntry === undefined) return null;

  const showItems =
    itemsEntry !== undefined &&
    (enabledEntry === undefined || enabledEntry.value !== false);

  const globalItems: string[] =
    itemsEntry !== undefined && Array.isArray(itemsEntry.globalValue)
      ? itemsEntry.globalValue.filter((v): v is string => typeof v === "string")
      : [...DEFAULT_DISPLAY_USAGE_ITEMS];

  const selectedSet = new Set(globalItems);
  const unknownItems = globalItems.filter((v) => !KNOWN_ITEM_SET.has(v));
  const itemsPending = itemsEntry !== undefined && pendingKey === itemsEntry.key;

  const toggleItem = (item: DisplayUsageItem): void => {
    if (itemsEntry === undefined) return;
    const nextSelected = new Set(selectedSet);
    if (nextSelected.has(item)) nextSelected.delete(item);
    else nextSelected.add(item);
    const next: string[] = [
      ...DISPLAY_USAGE_ITEMS.filter((k) => nextSelected.has(k)),
      ...unknownItems,
    ];
    commit(itemsEntry.key, next);
  };

  return (
    <section className="px-4 pt-3">
      <Label>{DISPLAY_USAGE_SETTING_GROUP.title}</Label>
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        Controls the usage footer and per-request usage lines shown in PTY/terminal tabs
        and standalone CLI runs — native transcript tabs render their own usage receipts.
        Edits write the global layer; changes apply to sessions started afterwards.
      </p>
      <div className="mt-1 divide-y divide-line-soft">
        {enabledEntry !== undefined && (
          <Row
            settingId={`omp:${DISPLAY_USAGE_ENABLED_KEY}`}
            title={enabledEntry.key}
            hint={
              enabledEntry.description !== ""
                ? enabledEntry.description
                : "Show usage lines below turns and API requests in omp's TUI and CLI."
            }
            badge={layerBadge(enabledEntry.layer)}
          >
            <SettingControl
              entry={enabledEntry}
              pendingKey={pendingKey}
              commit={commit}
            />
          </Row>
        )}

        {showItems && itemsEntry.type !== "array" && (
          <Row
            settingId={`omp:${DISPLAY_USAGE_ITEMS_KEY}`}
            title={itemsEntry.key}
            hint={itemsEntry.description}
            badge={layerBadge(itemsEntry.layer)}
          >
            <span
              className="max-w-56 truncate font-mono text-xs text-ink-mid"
              title={itemsEntry.key}
            >
              {itemsEntry.value === undefined ? "—" : JSON.stringify(itemsEntry.value)}
            </span>
          </Row>
        )}

        {showItems && itemsEntry.type === "array" && (
          <Row
            stacked
            settingId={`omp:${DISPLAY_USAGE_ITEMS_KEY}`}
            title={itemsEntry.key}
            hint={
              itemsEntry.description !== ""
                ? itemsEntry.description
                : "Which metrics appear on the turn footer and per-request usage lines."
            }
            badge={layerBadge(itemsEntry.layer)}
          >
            <div className="flex flex-col gap-2.5 pt-0.5">
              <div>
                <div className="mb-1 text-xs font-medium text-ink-faint">Turn footer</div>
                <div className="flex flex-wrap gap-1.5">
                  {TURN_ITEMS.map(({ key, label }) => (
                    <Button
                      key={key}
                      size="xs"
                      selected={selectedSet.has(key)}
                      disabled={itemsPending}
                      title={key}
                      onClick={() => toggleItem(key)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-faint">Per-request row</div>
                <div className="flex flex-wrap gap-1.5">
                  {REQUEST_ITEMS.map(({ key, label }) => (
                    <Button
                      key={key}
                      size="xs"
                      selected={selectedSet.has(key)}
                      disabled={itemsPending}
                      title={key}
                      onClick={() => toggleItem(key)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </Row>
        )}
      </div>
    </section>
  );
}

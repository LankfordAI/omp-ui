import {
  Suspense,
  createElement,
  lazy,
  useCallback,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { extractStreamingOpenUi, parseOpenUiArgs } from "@omp-ui/core/openui-contract";
import type { ToolItem } from "../lib/transcript";
import { linkify } from "./Markdown";
import { canDispatchOpenUiAction, formatOpenUiActionPrompt } from "../lib/openui-actions";
import { useStore } from "../store";
import { findOwner } from "../store/slices/view";
import { Slab } from "./ToolCard";
import { IconButton, IconClose, Modal, ProgressSweep } from "./ui";
import type { OpenUiSurfaceProps } from "./OpenUiSurface";

const OPENUI_DEVTOOLS_AUTOMOUNT_SYMBOL = Symbol.for("openui.devtools.autoMount");

function lazySurface<P extends object>(
  load: () => Promise<ComponentType<P>>,
): (props: P) => ReactNode {
  let loaded: ComponentType<P> | null = null;
  const preload = (): Promise<ComponentType<P>> => {
    (globalThis as Record<PropertyKey, unknown>)[OPENUI_DEVTOOLS_AUTOMOUNT_SYMBOL] = true;
    return load().then((component) => {
      loaded = component;
      return component;
    });
  };
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  return (props: P) => createElement(loaded ?? Lazy, props);
}

const LazyOpenUiSurface = lazySurface<OpenUiSurfaceProps>(() =>
  import("./OpenUiSurface").then((m) => m.OpenUiSurface),
);

function ExpandGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <path d="M8.5 2.5h3v3M11.5 2.5L7.8 6.2M5.5 11.5h-3v-3M2.5 11.5l3.7-3.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SourceGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <path d="M4.8 4.2L2 7l2.8 2.8M9.2 4.2L12 7l-2.8 2.8M7.8 2.8L6.2 11.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RunningSweep() {
  return (
    <div className="flex items-center gap-2 animate-rise">
      <span className="text-xs text-ink-faint">Running</span>
      <div className="flex-1">
        <ProgressSweep tone="copper" />
      </div>
    </div>
  );
}

export function OpenUiCard({ item, tabId }: { item: ToolItem; tabId?: string }) {
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const sendingRef = useRef(false);

  const isStreaming = item.status === "running";

  const handleContinue = useCallback(
    async (event: Parameters<NonNullable<OpenUiSurfaceProps["onContinueConversation"]>>[0]) => {
      const store = useStore.getState();
      const owner = tabId !== undefined ? findOwner(store.state, tabId) : undefined;
      const rpc = tabId !== undefined ? store.rpc[tabId] : undefined;
      const exited = tabId !== undefined ? store.exited[tabId] !== undefined : false;

      const verdict = canDispatchOpenUiAction({
        tabId,
        isStreaming,
        itemStatus: item.status,
        sending: sendingRef.current,
        record: owner?.record,
        rpc,
        exited,
      });

      if (!verdict.ok) {
        setNotice(verdict.reason);
        return;
      }

      sendingRef.current = true;
      setNotice(null);
      try {
        const text = formatOpenUiActionPrompt(event);
        const accepted = await store.sendPrompt(tabId!, text, "prompt");
        if (!accepted) {
          setNotice("Could not send action to this session.");
        }
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Could not send action to this session.");
      } finally {
        sendingRef.current = false;
      }
    },
    [tabId, isStreaming, item.status],
  );

  const handleCopySource = useCallback(async (source: string) => {
    try {
      await navigator.clipboard?.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setNotice("Could not copy OpenUI source to clipboard.");
    }
  }, []);

  if (item.status === "running") {
    const partial = extractStreamingOpenUi(item.args);
    if (partial.ui === null) {
      return <RunningSweep />;
    }
    return (
      <div className="group relative animate-rise" data-openui-card>
        <Suspense fallback={<RunningSweep />}>
          <LazyOpenUiSurface
            response={partial.ui}
            isStreaming={true}
            onContinueConversation={handleContinue}
            onNotice={setNotice}
          />
        </Suspense>
        <div className="mt-1.5">
          <RunningSweep />
        </div>
        {notice !== null && (
          <div role="status" className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-ink-dim">
            <span>{notice}</span>
            <IconButton label="Dismiss notice" onClick={() => setNotice(null)}>
              <IconClose />
            </IconButton>
          </div>
        )}
      </div>
    );
  }

  if (item.status === "error" || item.status === "cancelled" || item.status === "aborted") {
    const text = item.resultText?.trim() || (item.status === "error" ? "OpenUI card failed." : "OpenUI card cancelled.");
    return (
      <Slab className="max-h-48 animate-rise" tone={item.status === "error" ? "rose" : "neutral"}>
        {linkify(text)}
      </Slab>
    );
  }

  const parsed = parseOpenUiArgs(item.args);
  if (!parsed.ok) {
    const fallback = item.resultText?.trim() || parsed.reason;
    return (
      <Slab className="max-h-48 animate-rise" tone="rose">
        {linkify(fallback)}
      </Slab>
    );
  }

  const title = parsed.args.title ?? "Interactive view";
  const source = parsed.args.ui;

  return (
    <div className="group relative animate-rise" data-openui-card>
      <Suspense fallback={<RunningSweep />}>
        <LazyOpenUiSurface
          response={source}
          isStreaming={false}
          onContinueConversation={handleContinue}
          onNotice={setNotice}
        />
      </Suspense>

      <div className="pointer-events-none absolute inset-x-0 top-1.5 flex justify-end px-1.5">
        <div className="pointer-events-auto flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-1 rounded-md border border-line bg-overlay/85 px-1 py-0.5 opacity-0 backdrop-glass transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
          <IconButton
            label={showSource ? "Hide source" : "View source"}
            onClick={() => setShowSource((v) => !v)}
          >
            <SourceGlyph />
          </IconButton>
          <IconButton
            label="Expand to full view"
            onClick={() => setExpanded(true)}
          >
            <ExpandGlyph />
          </IconButton>
        </div>
      </div>

      {showSource && (
        <div className="mt-2 rounded-md border border-line bg-surface p-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ink-faint">OpenUI source</span>
            <button
              type="button"
              onClick={() => void handleCopySource(source)}
              className="rounded border border-line bg-overlay px-2 py-0.5 text-[11px] text-ink hover:bg-hover"
            >
              {copied ? "Copied" : "Copy source"}
            </button>
          </div>
          <pre
            data-selectable
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ink-dim"
          >
            {source}
          </pre>
        </div>
      )}

      {notice !== null && (
        <div role="status" className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-ink-dim">
          <span>{notice}</span>
          <IconButton label="Dismiss notice" onClick={() => setNotice(null)}>
            <IconClose />
          </IconButton>
        </div>
      )}

      {expanded && (
        <Modal onClose={() => setExpanded(false)} width="w-[min(64rem,calc(100vw-2rem))]" className="flex flex-col p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="truncate text-sm font-medium text-ink">{title}</h3>
            <IconButton label="Close dialog" onClick={() => setExpanded(false)}>
              <IconClose />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <Suspense fallback={<RunningSweep />}>
              <LazyOpenUiSurface
                response={source}
                isStreaming={false}
                onContinueConversation={handleContinue}
                onNotice={setNotice}
              />
            </Suspense>
          </div>
        </Modal>
      )}
    </div>
  );
}

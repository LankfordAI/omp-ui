import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useStore } from "./store";
import "./style.css";

performance.mark("omp-ui:entry-evaluated");
/**
 * The last-resort surface when the app shell itself throws — per-row damage is
 * absorbed by the transcript's own boundaries and never reaches this. Plain
 * markup on the void background: it must not depend on anything that can fail.
 */
function AppCrash({ error }: { error: Error }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 bg-void px-8 font-sans text-ink">
      <h1 className="text-base font-semibold">omp-ui hit a render error</h1>
      <p className="max-w-lg text-center text-sm text-ink-mid">The sessions themselves are unaffected — omp keeps running in the background. Reload to reattach.</p>
      <p className="max-w-lg text-center text-xs text-ink-faint">If this keeps happening, export a diagnostic bundle from Settings → Advanced or the command palette.</p>
      <pre
        data-selectable
        className="max-h-48 max-w-2xl overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-sunken px-3 py-2 font-mono text-xs leading-snug text-rose"
      >
        {error.stack ?? error.message}
      </pre>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded border border-line-strong bg-overlay px-3 py-1 text-sm text-ink transition-colors hover:bg-hover"
      >
        Reload
      </button>
    </div>
  );
}

const tree = (
  <ErrorBoundary fallback={(error) => <AppCrash error={error} />}>
    <App />
  </ErrorBoundary>
);
const root = createRoot(document.getElementById("root")!, {
  // Boundaries above catch render errors; these catch what they can't —
  // errors in effects, event handlers rethrown by React, and anything the
  // boundaries themselves throw. Logging beats React's default silent unmount.
  onUncaughtError: (error, info) => {
    console.error("uncaught render error:", error, info.componentStack);
  },
  onCaughtError: (error, info) => {
    console.error("render error (caught by boundary):", error, info.componentStack);
  },
});
// Render once initial IPC hydration settles (typically <5ms) so React commits
// the authoritative UI in one pass instead of blocking the IPC reply behind a
// throwaway skeleton render.
let mounted = false;
const mountOnce = (): void => {
  if (mounted) return;
  mounted = true;
  root.render(import.meta.env.DEV ? <StrictMode>{tree}</StrictMode> : tree);
};
const fallbackMount = setTimeout(mountOnce, 25);
void useStore
  .getState()
  .init()
  .catch((error: unknown) => {
    console.error("initial backend hydration failed:", error);
  })
  .finally(() => {
    clearTimeout(fallbackMount);
    mountOnce();
  });

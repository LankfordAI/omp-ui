import { createElement, useEffect, useMemo, useRef, useState } from "react";
import {
  composeHtmlArtifactDocument,
  HTML_ARTIFACT_MAX_BYTES,
  HTML_ARTIFACT_PARTITION,
  htmlArtifactDataUrl,
  htmlArtifactThemeCss,
} from "@omp-ui/core/html-artifact";
import { IS_ELECTRON } from "../../lib/platform";
import { useTheme } from "../../lib/themes";
import { useStore } from "../../store";
import { Button } from "../ui";

const utf8Encoder = new TextEncoder();

/**
 * Sandboxed HTML preview for `.html` / `.htm` files opened in `EditorPane`.
 * Reuses the ADR-0082 locked guest boundary: on Electron desktop with artifact
 * scripts enabled, renders inside `HTML_ARTIFACT_PARTITION`; otherwise renders
 * inside an empty-sandbox static `<iframe>`.
 */
export function HtmlPreview({
  html,
  title,
}: {
  html: string;
  title: string;
}) {
  const theme = useTheme();
  const scriptsSetting = useStore((s) => s.state?.htmlArtifactScripts ?? true);
  const scripts = scriptsSetting && IS_ELECTRON;
  const [failed, setFailed] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const webviewRef = useRef<HTMLElement | null>(null);

  const byteLength = useMemo(() => utf8Encoder.encode(html).byteLength, [html]);
  const oversized = byteLength > HTML_ARTIFACT_MAX_BYTES;
  const hasScripts = useMemo(() => /<script\b|\son[a-z]+\s*=/i.test(html), [html]);

  const doc = useMemo(
    () =>
      oversized
        ? null
        : composeHtmlArtifactDocument(
            html,
            htmlArtifactThemeCss(theme.tokens, theme.dark),
            scripts,
          ),
    [html, theme, scripts, oversized],
  );
  const src = useMemo(
    () => (doc !== null && scripts ? htmlArtifactDataUrl(doc) : null),
    [doc, scripts],
  );

  useEffect(() => {
    setFailed(false);
    setScriptError(null);
  }, [html]);

  useEffect(() => {
    const el = webviewRef.current;
    if (el === null || src === null) return;
    const onGone = (): void => setFailed(true);
    const onFailLoad = (event: Event): void => {
      const isMainFrame = "isMainFrame" in event ? event.isMainFrame : true;
      const errorCode = "errorCode" in event ? event.errorCode : undefined;
      if (isMainFrame !== false && errorCode !== -3) setFailed(true);
    };
    const onConsole = (event: Event): void => {
      const level = "level" in event ? event.level : undefined;
      const rawMessage = "message" in event ? event.message : undefined;
      if ((level === 3 || level === "error") && typeof rawMessage === "string") {
        const clean = [...rawMessage]
          .map((ch) => {
            const code = ch.charCodeAt(0);
            return code < 32 || code === 127 ? " " : ch;
          })
          .join("")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 240);
        if (clean !== "") setScriptError((prev) => prev ?? clean);
      }
    };
    setScriptError(null);
    el.addEventListener("did-fail-load", onFailLoad);
    el.addEventListener("render-process-gone", onGone);
    el.addEventListener("console-message", onConsole);
    return () => {
      el.removeEventListener("did-fail-load", onFailLoad);
      el.removeEventListener("render-process-gone", onGone);
      el.removeEventListener("console-message", onConsole);
    };
  }, [src, reload]);

  if (oversized || doc === null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-xs text-ink-dim">
        <p className="max-w-md">
          This HTML file exceeds the {HTML_ARTIFACT_MAX_BYTES / 1024} KiB preview limit. Switch to Source to inspect it.
        </p>
      </div>
    );
  }

  if (failed) {
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-surface px-4 text-xs text-ink-dim"
      >
        <span>This HTML preview failed to load.</span>
        <Button
          size="xs"
          onClick={() => {
            setFailed(false);
            setScriptError(null);
            setReload((n) => n + 1);
          }}
        >
          Reload
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!scripts && hasScripts && (
        <div className="shrink-0 border-b border-line bg-sunken/70 px-3 py-1 text-xs text-ink-dim">
          {IS_ELECTRON
            ? "This HTML file uses scripts, which are off in Settings → Artifacts."
            : "This viewer never runs HTML preview scripts; interactive behavior did not run."}
        </div>
      )}
      {scriptError !== null && (
        <div
          role="alert"
          data-html-preview-script-error
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-rose/10 px-3 py-1 text-xs text-rose"
        >
          <span className="min-w-0 flex-1 break-words">Script error: {scriptError}</span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setScriptError(null);
                setReload((n) => n + 1);
              }}
            >
              Reload
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setScriptError(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      {src !== null ? (
        createElement("webview", {
          key: reload,
          ref: webviewRef,
          src,
          partition: HTML_ARTIFACT_PARTITION,
          title,
          className: "block min-h-0 w-full flex-1",
          style: { display: "flex" },
        })
      ) : (
        <iframe
          title={title}
          sandbox=""
          srcDoc={doc}
          className="block min-h-0 w-full flex-1 border-0"
        />
      )}
    </div>
  );
}

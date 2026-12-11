import { useCallback, useEffect, useRef, useState } from "react";
import { desktopPaneMedia } from "../backend";
import { useAndroidBack } from "../lib/android-back";
import { findOwner, findRecord, useStore } from "../store";
import { Button, IconLock, Label } from "./ui";

/** Renders one argv token unambiguously so whitespace or shell metacharacters never disguise arguments. */
function formatArgvToken(token: string): string {
  if (token.length === 0) return '""';
  if (/^[A-Za-z0-9._/:=@+-]+$/.test(token)) return token;
  return JSON.stringify(token);
}

/**
 * The ephemeral session-secret confirmation card (ADR-0105).
 *
 * - First use (`held === false`): collects the secret on the owning desktop app
 *   with an unchecked-by-default "Keep until this session settles" toggle. On
 *   remote viewers or web/Android clients, renders read-only with a working Deny
 *   button so plaintext secrets never cross remote transports.
 * - Held reuse (`held === true`): 1-click Allow / Deny with no secret input
 *   (works on both owner desktop and remote viewers via `answerSecretRequestHeld`).
 */
export function SecretRequestCard({ tabId }: { tabId: string }) {
  const request = useStore((s) => findRecord(s.state, tabId)?.secretRequest ?? null);
  const ownerInstanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const answerSecretRequestNew = useStore((s) => s.answerSecretRequestNew);
  const answerSecretRequestHeld = useStore((s) => s.answerSecretRequestHeld);
  const promptId = request?.promptId ?? null;
  const canEnterNewSecret = ownerInstanceId === null && desktopPaneMedia !== null;

  const [secret, setSecret] = useState<{ promptId: string; value: string } | null>(null);
  const [keep, setKeep] = useState<{ promptId: string; value: boolean } | null>(null);
  const [autoApproveOrigin, setAutoApproveOrigin] = useState<{ promptId: string; value: boolean } | null>(null);
  const [failure, setFailure] = useState<{ promptId: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useAndroidBack({ open: request !== null, refs: root, kind: "blocker", onBack: "block" });

  // Wipe any typed secret from React state on unmount or prompt switch.
  useEffect(() => {
    return () => {
      setSecret(null);
    };
  }, [promptId]);

  const value = secret !== null && secret.promptId === promptId ? secret.value : "";
  const keepChecked = keep !== null && keep.promptId === promptId ? keep.value : false;
  const autoApproveChecked =
    autoApproveOrigin !== null && autoApproveOrigin.promptId === promptId ? autoApproveOrigin.value : false;
  const reason = failure !== null && failure.promptId === promptId ? failure.reason : null;

  const deny = useCallback(async (): Promise<void> => {
    if (promptId === null) return;
    setSecret(null);
    setBusy(true);
    try {
      const result = await answerSecretRequestHeld(tabId, promptId, "deny", false);
      if (!result.ok) setFailure({ promptId, reason: result.reason });
    } finally {
      setBusy(false);
    }
  }, [promptId, tabId, answerSecretRequestHeld]);

  const allow = async (): Promise<void> => {
    if (request === null || promptId === null) return;
    setBusy(true);
    try {
      if (request.held) {
        const result = await answerSecretRequestHeld(
          tabId,
          promptId,
          "allow",
          request.kind === "http" && autoApproveChecked,
        );
        if (!result.ok) setFailure({ promptId, reason: result.reason });
        return;
      }
      const submitted = value;
      setSecret(null);
      const result = await answerSecretRequestNew(
        tabId,
        promptId,
        submitted,
        keepChecked,
        request.kind === "http" && keepChecked && autoApproveChecked,
      );
      if (!result.ok) setFailure({ promptId, reason: result.reason });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (promptId === null) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        void deny();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [promptId, deny]);

  if (request === null) return null;
  const title = `Secret: ${request.name}`;

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      data-secret-request-card
      className="animate-rise pointer-events-auto mx-auto mb-2 w-full max-w-[var(--transcript-max)] rounded-md border border-line ambient glass-surface shadow-float"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <span className="flex min-w-0 items-center gap-1.5">
          <IconLock className="size-3.5 shrink-0 text-copper" />
          <Label>{title}</Label>
        </span>
        <span className="max-w-full rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] text-ink-mid [overflow-wrap:anywhere]">
          {request.kind === "exec"
            ? request.deliver.kind === "stdin"
              ? request.deliver.appendNewline
                ? "stdin"
                : "stdin (raw)"
              : `env: ${request.deliver.envVar}`
            : `header: ${request.injectHeader}`}
        </span>
      </div>

      <div className="space-y-2 px-4 pt-2 text-xs leading-snug text-ink-mid">
        {request.reason !== null && <p className="text-ink [overflow-wrap:anywhere]">{request.reason}</p>}

        {request.kind === "exec" ? (
          <div className="space-y-1 rounded-sm border border-line bg-surface/70 px-2.5 py-2 font-mono text-[11px]">
            <div
              data-selectable
              data-secret-argv
              className="flex max-h-64 flex-wrap gap-1 overflow-y-auto text-ink"
            >
              {request.argv.map((tok, i) => (
                <span
                  key={i}
                  className="min-w-0 max-w-full whitespace-pre-wrap rounded bg-void/70 px-1 py-0.5 [overflow-wrap:anywhere]"
                >
                  {formatArgvToken(tok)}
                </span>
              ))}
            </div>
            <p data-selectable className="truncate text-ink-faint" title={request.cwd}>
              cwd: {request.cwd}
            </p>
          </div>
        ) : (
          <div className="space-y-1 rounded-sm border border-line bg-surface/70 px-2.5 py-2 font-mono text-[11px]">
            <p
              data-selectable
              data-secret-http-target
              className="max-h-40 overflow-y-auto break-all text-ink"
            >
              {request.method} {request.origin}
              {request.pathAndQuery}
            </p>
            <p className="text-ink-faint [overflow-wrap:anywhere]">
              Inject: {request.injectHeader}: {request.injectPrefix}
              &lt;secret&gt; · {request.hasBody ? "with body" : "no body"} · redirects not followed
            </p>
          </div>
        )}

        <p className="text-ink-faint">
          The value stays out of the model and transcript; the{" "}
          {request.kind === "exec" ? "command above" : "endpoint above"} receives it directly.
        </p>

        {request.kind === "exec" && request.persistsWarning !== null && (
          <p
            data-secret-persist-warning
            className="rounded-sm border border-copper/40 bg-copper/10 px-2.5 py-1.5 text-copper [overflow-wrap:anywhere]"
          >
            {request.persistsWarning}
          </p>
        )}

        {request.held ? (
          <div className="space-y-1.5">
            <p className="text-ink">
              Using held secret <span className="font-mono">&lsquo;{request.name}&rsquo;</span> from this session.
            </p>
            {request.kind === "http" && (
              <label className="flex cursor-pointer items-center gap-2 text-ink-mid">
                <input
                  data-secret-auto-approve
                  type="checkbox"
                  checked={autoApproveChecked}
                  disabled={busy}
                  onChange={(e) => setAutoApproveOrigin({ promptId: request.promptId, value: e.target.checked })}
                />
                <span>Auto-approve {request.origin} until settled</span>
              </label>
            )}
          </div>
        ) : canEnterNewSecret ? (
          <div className="space-y-2">
            <input
              key={request.promptId}
              data-secret-request-input
              data-selectable
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={`Enter ${request.name}`}
              value={value}
              disabled={busy}
              onChange={(e) => setSecret({ promptId: request.promptId, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && value.length > 0 && !busy) {
                  e.preventDefault();
                  void allow();
                } else if (e.key === "Escape" && !busy) {
                  e.preventDefault();
                  void deny();
                }
              }}
              className="w-full rounded-sm border border-line bg-surface px-2 py-1.5 font-mono text-ink outline-none focus:border-ink-mid"
            />
            <div className="space-y-1">
              <label className="flex cursor-pointer items-center gap-2 text-ink-mid">
                <input
                  data-secret-keep
                  type="checkbox"
                  checked={keepChecked}
                  disabled={busy}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setKeep({ promptId: request.promptId, value: checked });
                    if (!checked) setAutoApproveOrigin({ promptId: request.promptId, value: false });
                  }}
                />
                <span>Keep until this session settles</span>
              </label>
              {request.kind === "http" && keepChecked && (
                <label className="ml-5 flex cursor-pointer items-center gap-2 text-ink-mid">
                  <input
                    data-secret-auto-approve
                    type="checkbox"
                    checked={autoApproveChecked}
                    disabled={busy}
                    onChange={(e) => setAutoApproveOrigin({ promptId: request.promptId, value: e.target.checked })}
                  />
                  <span>Auto-approve {request.origin} until settled</span>
                </label>
              )}
            </div>
          </div>
        ) : (
          <p data-secret-remote-notice className="rounded-sm border border-line bg-surface/70 px-2.5 py-2 text-ink">
            Enter this secret on the desktop app hosting this session.
          </p>
        )}

        {reason !== null && (
          <p role="alert" className="text-rose">
            {reason}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 px-4 pb-3 pt-3">
        <Button variant="ghost" disabled={busy} onClick={() => void deny()}>
          Deny
        </Button>
        {(request.held || canEnterNewSecret) && (
          <Button
            variant="solid"
            tone="signal"
            disabled={busy || (!request.held && value.length === 0)}
            onClick={() => void allow()}
          >
            Allow
          </Button>
        )}
      </div>
    </div>
  );
}

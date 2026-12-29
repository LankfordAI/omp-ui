import { escapeHtml } from "@omp-ui/core/html";
import {
  NATIVE_SHARE_INVITE_APPROVAL_PATH,
  NATIVE_SHARE_INVITE_BEGIN_PATH,
  NATIVE_SHARE_INVITE_PREVIEW_PATH,
  NATIVE_SHARE_INVITE_REDEEM_PATH,
  NATIVE_SHARE_PREVIEW_PATH,
  NATIVE_SHARE_REDEEM_PATH,
  NATIVE_SHARE_SIGNIN_BEGIN_PATH,
  NATIVE_SHARE_SIGNIN_FINISH_PATH,
  nativeShareDisclosure,
} from "@omp-ui/core/native-share";

/** Serializes JSON safely for embedding inside an HTML `<script>` element. */
function safeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * Friendly HTML status page for inactive or paused share links.
 * Uses the same dark card styling and strict CSP with no scripts.
 */
export function shareStatusPage(
  kind: "unavailable" | "paused",
  hostLabel?: string,
  sessionTitle?: string,
  shareId?: string,
  nonce?: string,
): string {
  const isPaused = kind === "paused";
  const badge = isPaused ? "Session hibernated" : "Link unavailable";
  const heading = isPaused
    ? "Session hibernated — waiting for host to resume"
    : "This share link is unavailable";
  const hostText = hostLabel ? ` on ${escapeHtml(hostLabel)}` : "";
  const titleText = sessionTitle ? ` (${escapeHtml(sessionTitle)})` : "";
  const body = isPaused
    ? `The shared session${titleText}${hostText} is currently hibernated. Keep this tab open or bookmark it — this page will reconnect automatically when the host resumes it.`
    : "This link may have expired, reached its use limit, or been revoked by the host. Ask the host for a new invite link.";
  const pollScript =
    isPaused && shareId && nonce
      ? `<div class="actions"><button id="check-btn" type="button">Check again</button></div>
<script nonce="${escapeHtml(nonce)}">
(function() {
  var statusUrl = ${safeScriptJson(`/share/${encodeURIComponent(shareId)}/status`)};
  var btn = document.getElementById("check-btn");
  var badgeEl = document.getElementById("status-badge");
  var headingEl = document.getElementById("status-heading");
  var bodyEl = document.getElementById("status-body");
  var timer = null;
  function check() {
    fetch(statusUrl, { cache: "no-store" })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(data) {
        if (!data) return;
        if (data.status === "active") {
          location.reload();
        } else if (data.status === "unavailable") {
          if (timer) clearInterval(timer);
          if (badgeEl) badgeEl.textContent = "Link unavailable";
          if (headingEl) headingEl.textContent = "This share link is unavailable";
          if (bodyEl) bodyEl.textContent = "This link may have expired, reached its use limit, or been revoked by the host. Ask the host for a new invite link.";
          if (btn) btn.style.display = "none";
        }
      })
      .catch(function() {});
  }
  if (btn) btn.addEventListener("click", check);
  timer = setInterval(function() {
    if (!document.hidden) check();
  }, 4000);
  document.addEventListener("visibilitychange", function() {
    if (!document.hidden) check();
  });
})();
</script>`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${badge} — omp-ui share</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { display:flex; align-items:center; justify-content:center; min-height:100dvh;
         background:#0a0b0d; color:#c8d0da; font:14px/1.5 system-ui,sans-serif; padding:24px; }
  .card { width:100%; max-width:24rem; }
  h1 { font-size:18px; font-weight:600; color:#e6ebf2; margin-bottom:8px; }
  p { font-size:13px; color:#8b95a3; line-height:1.5; }
  .badge { display:inline-block; border:1px solid #2a3038; border-radius:999px;
    padding:1px 8px; font-size:11px; color:#8b95a3; margin-bottom:12px; }
  .actions { margin-top:16px; }
  button { background:#181c22; color:#e6ebf2; border:1px solid #2a3038; border-radius:6px;
    padding:6px 12px; font-size:13px; cursor:pointer; }
  button:hover { background:#222831; }
</style>
</head>
<body>
<div class="card" role="status">
  <span id="status-badge" class="badge">${badge}</span>
  <h1 id="status-heading">${heading}</h1>
  <p id="status-body">${body}</p>
  ${pollScript}
</div>
</body>
</html>`;
}

/**
 * Scanner-safe join page for one native share. GET is read-only: the invite
 * secret rides in the URL fragment (`#secret`), which browsers never send to
 * the server, so link unfurlers cannot consume or redeem a share.
 */
export function sharePage(
  info: {
    shareId: string;
    hostLabel: string;
    sessionTitle: string;
    role: "viewer" | "participant";
    scopeKind?: "tab" | "project" | "member";
    allowStartSession?: boolean;
    allowResumeSession?: boolean;
    alreadySignedInAsHost?: boolean;
    hasBoundDisplayName?: boolean;
  },
  nonce: string,
): string {
  const scope: "tab" | "project" =
    info.scopeKind === "project" || info.scopeKind === "member" ? "project" : "tab";
  const title = escapeHtml(info.sessionTitle || (scope === "project" ? "Shared project" : "Shared session"));
  const host = escapeHtml(info.hostLabel);
  const badge = info.role === "participant" ? "Collaborate" : "View-only";
  const joinLabel = scope === "project" ? "Join project" : "Join session";
  const disclosureLines = nativeShareDisclosure(
    scope,
    info.role,
    info.allowStartSession === true,
    info.allowResumeSession === true,
  );
  const disclosureHtml = `<ul class="disclosure">\n${disclosureLines.map((line) => `    <li>${escapeHtml(line)}</li>`).join("\n")}\n  </ul>`;
  const shareId = safeScriptJson(info.shareId);
  const role = safeScriptJson(info.role);
  const previewPath = safeScriptJson(NATIVE_SHARE_PREVIEW_PATH);
  const redeemPath = safeScriptJson(NATIVE_SHARE_REDEEM_PATH);
  const nonceAttr = escapeHtml(nonce);
  const hostNotice = info.alreadySignedInAsHost
    ? `\n  <p class="notice" role="note">This browser is already signed in as the host, so joining here will open your host session instead of a guest view. Open this link in a private window to test as a guest.</p>`
    : "";
  const isBound = info.hasBoundDisplayName === true;
  const formHtml = isBound
    ? `  <p class="status" id="status">Checking invite…</p>
  <button id="retry" type="button" hidden>Retry</button>
  <form id="join" hidden>
    <p class="identity" id="identity"></p>
    <button id="submit" type="submit">${joinLabel}</button>
  </form>`
    : `  <form id="join">
    <label for="name">Your display name</label>
    <input id="name" name="displayName" type="text" maxlength="48" required autofocus autocomplete="nickname" placeholder="Alex">
    <button id="submit" type="submit">${joinLabel}</button>
  </form>`;
  const scriptHtml = isBound
    ? `(function () {
  var secret = window.location.hash.slice(1);
  if (window.location.hash && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", window.location.pathname);
  }
  var form = document.getElementById("join");
  var statusEl = document.getElementById("status");
  var retryBtn = document.getElementById("retry");
  var identityEl = document.getElementById("identity");
  var err = document.getElementById("err");
  var submit = document.getElementById("submit");
  if (!secret) {
    statusEl.hidden = true;
    err.textContent = "This invite link is missing its secret. Reopen the full original link from the host.";
    return;
  }
  function loadPreview() {
    err.textContent = "";
    statusEl.hidden = false;
    retryBtn.hidden = true;
    fetch(${previewPath}, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shareId: ${shareId},
        secret: secret
      })
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) {
          var invalidErr = new Error(body.error || "This share link is invalid or expired.");
          invalidErr.terminal = true;
          throw invalidErr;
        }
        statusEl.hidden = true;
        identityEl.textContent = body.guestDisplayName
          ? "Anyone with this one-time link can join as " + body.guestDisplayName + "."
          : "Ready to join";
        form.hidden = false;
      });
    }).catch(function (e) {
      statusEl.hidden = true;
      err.textContent = e && e.message ? e.message : "Could not check this invite link.";
      if (!e || !e.terminal) retryBtn.hidden = false;
    });
  }
  retryBtn.addEventListener("click", loadPreview);
  loadPreview();
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    err.textContent = "";
    submit.disabled = true;
    fetch(${redeemPath}, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shareId: ${shareId},
        secret: secret,
        role: ${role}
      })
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) throw new Error(body.error || "Could not join this session.");
        window.location.replace("/");
      });
    }).catch(function (e) {
      err.textContent = e && e.message ? e.message : "Could not join this session.";
      submit.disabled = false;
    });
  });
})();`
    : `(function () {
  var secret = window.location.hash.slice(1);
  if (window.location.hash && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", window.location.pathname);
  }
  var form = document.getElementById("join");
  var err = document.getElementById("err");
  var submit = document.getElementById("submit");
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    err.textContent = "";
    submit.disabled = true;
    fetch(${redeemPath}, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shareId: ${shareId},
        secret: secret,
        displayName: document.getElementById("name").value,
        role: ${role}
      })
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) throw new Error(body.error || "Could not join this session.");
        window.location.replace("/");
      });
    }).catch(function (e) {
      err.textContent = e && e.message ? e.message : "Could not join this session.";
      submit.disabled = false;
    });
  });
})();`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — omp-ui share</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { display:flex; align-items:center; justify-content:center; min-height:100dvh;
         background:#0a0b0d; color:#c8d0da; font:14px/1.5 system-ui,sans-serif; padding:24px; }
  .card { width:100%; max-width:22rem; }
  h1 { font-size:18px; font-weight:600; color:#e6ebf2; margin-bottom:4px; }
  .sub { font-size:12px; color:#8b95a3; margin-bottom:20px; }
  .status { font-size:13px; color:#8b95a3; margin-bottom:8px; }
  .identity { padding:9px 12px; border:1px solid #2a3038; border-radius:6px;
    background:#14171b; color:#e6ebf2; font-size:13px; font-weight:500; }
  label { display:block; font-size:12px; color:#8b95a3; margin-bottom:6px; }
  input { width:100%; padding:9px 12px; border:1px solid #2a3038;
    border-radius:6px; background:#14171b; color:#e6ebf2; font:inherit; outline:none; }
  input:focus { border-color:#4a5568; }
  button { margin-top:12px; width:100%; padding:9px 12px; border:none; border-radius:6px;
    background:#c8d0da; color:#0a0b0d; font:inherit; font-weight:600; cursor:pointer; }
  button:disabled { opacity:.6; cursor:default; }
  .badge { display:inline-block; border:1px solid #2a3038; border-radius:999px;
    padding:1px 8px; font-size:11px; color:#8b95a3; margin-bottom:12px; }
  .notice { margin-bottom:16px; padding:10px 12px; border:1px solid #4a3f28; border-radius:6px;
    background:#1c1912; color:#e5cfa0; font-size:12px; line-height:1.45; }
  .disclosure { margin:0 0 16px; padding:10px 12px 10px 26px; border:1px solid #232830; border-radius:6px;
    background:#111418; color:#a9b3c1; font-size:12px; line-height:1.45; }
  .disclosure li + li { margin-top:4px; }
  .err { margin-top:10px; color:#f87171; font-size:12px; min-height:1.25rem; }
  .hint { margin-top:8px; font-size:11px; color:#8b95a3; }
</style>
</head>
<body>
<div class="card">
  <span class="badge">${badge}</span>
  <h1>${title}</h1>
  <p class="sub">Shared by ${host} in Multiplayer</p>${hostNotice}
  ${disclosureHtml}
${formHtml}
  <p class="err" id="err" role="alert"></p>
  <p class="hint">Your name is visible to the host and other guests.</p>
</div>
<script nonce="${nonceAttr}">
${scriptHtml}
</script>
</body>
</html>`;
}

/**
 * Scanner-safe enrollment page for a named member invite.
 * GET is read-only and never embeds the person's display name in HTML;
 * the page reads `#secret` from the fragment, strips it from the URL,
 * previews via `POST /share/invite/preview`, and enrolls a passkey (or
 * falls back to a durable HttpOnly device token).
 */
export function memberEnrollmentPage(
  info: {
    inviteId: string;
    hostLabel: string;
    alreadySignedInAsHost?: boolean;
  },
  nonce: string,
): string {
  const host = escapeHtml(info.hostLabel);
  const inviteId = safeScriptJson(info.inviteId);
  const previewPath = safeScriptJson(NATIVE_SHARE_INVITE_PREVIEW_PATH);
  const beginPath = safeScriptJson(NATIVE_SHARE_INVITE_BEGIN_PATH);
  const redeemPath = safeScriptJson(NATIVE_SHARE_INVITE_REDEEM_PATH);
  const approvalPath = safeScriptJson(NATIVE_SHARE_INVITE_APPROVAL_PATH);
  const hostWarn = info.alreadySignedInAsHost
    ? `<p class="warn">You are already signed in as the host on this browser. Enrolling here will use your member session on this browser.</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Join ${host} — omp-ui</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { display:flex; align-items:center; justify-content:center; min-height:100dvh;
         background:#0a0b0d; color:#c8d0da; font:14px/1.5 system-ui,sans-serif; padding:24px; }
  .card { width:100%; max-width:25rem; }
  h1 { font-size:18px; font-weight:600; color:#e6ebf2; margin-bottom:6px; }
  p { font-size:13px; color:#8b95a3; margin-bottom:12px; }
  .badge { display:inline-block; border:1px solid #2a3038; border-radius:999px;
    padding:1px 8px; font-size:11px; color:#9cc2ff; margin-bottom:10px; }
  .warn { color:#e0a458; font-size:12px; }
  .err { color:#f06c6c; font-size:12px; min-height:18px; margin-top:8px; }
  label { display:block; font-size:12px; color:#8b95a3; margin-bottom:4px; }
  input { width:100%; background:#12151a; color:#e6ebf2; border:1px solid #2a3038;
    border-radius:6px; padding:8px 10px; font-size:13px; margin-bottom:12px; }
  button { width:100%; background:#23406e; color:#e6ebf2; border:1px solid #3862a3;
    border-radius:6px; padding:9px 12px; font-size:13px; font-weight:500; cursor:pointer; }
  button:disabled { opacity:0.5; cursor:default; }
  .code { font:600 28px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace; letter-spacing:0.18em;
    color:#e6ebf2; background:#12151a; border:1px solid #2a3038; border-radius:8px;
    padding:14px; text-align:center; margin:12px 0; }
  .hidden { display:none; }
</style>
</head>
<body>
<div class="card">
  <span class="badge">Member invite</span>
  <h1 id="heading">Checking invite…</h1>
  <p id="subtitle">Host: ${host}</p>
  ${hostWarn}
  <form id="enroll-form" class="hidden">
    <label for="device-label">Device name</label>
    <input id="device-label" type="text" maxlength="64" placeholder="e.g. Work laptop" autocomplete="off">
    <button id="submit-btn" type="submit">Enroll this device</button>
  </form>
  <div id="pending-box" class="hidden" role="status">
    <p>Waiting for the host to approve this device. Confirm this code with the host:</p>
    <div id="verify-code" class="code"></div>
    <p id="pending-status">Waiting for approval…</p>
  </div>
  <p id="err" class="err" role="alert"></p>
</div>
<script nonce="${escapeHtml(nonce)}">
(function () {
  var inviteId = ${inviteId};
  var secret = window.location.hash ? window.location.hash.slice(1) : "";
  if (window.location.hash && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", window.location.pathname);
  }
  var heading = document.getElementById("heading");
  var subtitle = document.getElementById("subtitle");
  var form = document.getElementById("enroll-form");
  var deviceInput = document.getElementById("device-label");
  var submitBtn = document.getElementById("submit-btn");
  var pendingBox = document.getElementById("pending-box");
  var verifyCodeEl = document.getElementById("verify-code");
  var pendingStatusEl = document.getElementById("pending-status");
  var errEl = document.getElementById("err");

  function b64uToBuf(str) {
    var pad = "=".repeat((4 - (str.length % 4)) % 4);
    var b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bufToB64u(buf) {
    var bytes = new Uint8Array(buf);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }

  var previewData = null;
  if (!secret) {
    heading.textContent = "Invite link incomplete";
    errEl.textContent = "This invite link is missing its secret fragment. Ask the host for the full link.";
    return;
  }

  fetch(${previewPath}, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inviteId: inviteId, secret: secret })
  }).then(function (res) {
    return res.json().then(function (body) {
      if (!res.ok) throw new Error(body.error || "Invite unavailable.");
      previewData = body;
      heading.textContent = "Join as " + body.displayName;
      subtitle.textContent = "Host: " + body.hostLabel + (body.passkeySupported ? " · Passkey supported" : " · Browser device token");
      deviceInput.value = navigator.platform ? navigator.platform + " browser" : "Browser";
      form.classList.remove("hidden");
    });
  }).catch(function (e) {
    heading.textContent = "Invite unavailable";
    errEl.textContent = e && e.message ? e.message : "Could not load invite.";
  });

  function pollApproval(requestId, pollSecret) {
    var timer = setInterval(function () {
      fetch(${approvalPath}, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestId, pollSecret: pollSecret })
      }).then(function (res) { return res.json(); })
        .then(function (body) {
          if (body.status === "approved") {
            clearInterval(timer);
            window.location.replace("/");
          } else if (body.status === "denied" || body.status === "expired") {
            clearInterval(timer);
            pendingStatusEl.textContent = body.status === "denied" ? "Approval denied by host." : "Approval request expired.";
          }
        }).catch(function () {});
    }, 2000);
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    errEl.textContent = "";
    submitBtn.disabled = true;
    var deviceLabel = (deviceInput.value || "").trim() || "Browser";

    var enrollPromise = Promise.resolve(null);
    if (previewData && previewData.passkeySupported && window.PublicKeyCredential && navigator.credentials) {
      enrollPromise = fetch(${beginPath}, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteId: inviteId, secret: secret })
      }).then(function (res) {
        return res.json().then(function (opts) {
          if (!res.ok) throw new Error(opts.error || "Could not start passkey enrollment.");
          return navigator.credentials.create({
            publicKey: {
              challenge: b64uToBuf(opts.challenge),
              rp: { name: opts.rpName, id: opts.rpId },
              user: {
                id: b64uToBuf(opts.userId),
                name: opts.userName,
                displayName: opts.userDisplayName
              },
              pubKeyCredParams: opts.pubKeyCredParams,
              authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
              timeout: 60000,
              attestation: "none"
            }
          }).then(function (cred) {
            if (!cred || !cred.response) return null;
            return {
              challenge: opts.challenge,
              clientDataJSON: bufToB64u(cred.response.clientDataJSON),
              attestationObject: bufToB64u(cred.response.attestationObject)
            };
          });
        });
      }).catch(function () {
        // Fallback to durable device token if user cancels or platform authenticator unavailable
        return null;
      });
    }

    enrollPromise.then(function (webauthn) {
      return fetch(${redeemPath}, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteId: inviteId,
          secret: secret,
          deviceLabel: deviceLabel,
          webauthn: webauthn
        })
      });
    }).then(function (res) {
      return res.json().then(function (body) {
        if (res.status === 202 && body.status === "pending_approval") {
          form.classList.add("hidden");
          verifyCodeEl.textContent = body.verificationCode || "";
          pendingBox.classList.remove("hidden");
          pollApproval(body.requestId, body.pollSecret);
          return;
        }
        if (!res.ok) throw new Error(body.error || "Could not complete enrollment.");
        window.location.replace("/");
      });
    }).catch(function (e) {
      errEl.textContent = e && e.message ? e.message : "Enrollment failed.";
      submitBtn.disabled = false;
    });
  });
})();
</script>
</body>
</html>`;
}

/**
 * Returning member passkey sign-in page (`GET /share/signin`).
 */
export function memberSignInPage(info: { hostLabel: string }, nonce: string): string {
  const host = escapeHtml(info.hostLabel);
  const beginPath = safeScriptJson(NATIVE_SHARE_SIGNIN_BEGIN_PATH);
  const finishPath = safeScriptJson(NATIVE_SHARE_SIGNIN_FINISH_PATH);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in — ${host}</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { display:flex; align-items:center; justify-content:center; min-height:100dvh;
         background:#0a0b0d; color:#c8d0da; font:14px/1.5 system-ui,sans-serif; padding:24px; }
  .card { width:100%; max-width:24rem; }
  h1 { font-size:18px; font-weight:600; color:#e6ebf2; margin-bottom:8px; }
  p { font-size:13px; color:#8b95a3; margin-bottom:14px; }
  button { width:100%; background:#23406e; color:#e6ebf2; border:1px solid #3862a3;
    border-radius:6px; padding:9px 12px; font-size:13px; font-weight:500; cursor:pointer; }
  button:disabled { opacity:0.5; cursor:default; }
  .err { color:#f06c6c; font-size:12px; min-height:18px; margin-top:8px; }
</style>
</head>
<body>
<div class="card">
  <h1>Sign in to ${host}</h1>
  <p>Use your enrolled passkey to resume your member session.</p>
  <button id="signin-btn" type="button">Sign in with passkey</button>
  <p id="err" class="err" role="alert"></p>
</div>
<script nonce="${escapeHtml(nonce)}">
(function () {
  var btn = document.getElementById("signin-btn");
  var errEl = document.getElementById("err");
  function b64uToBuf(str) {
    var pad = "=".repeat((4 - (str.length % 4)) % 4);
    var b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bufToB64u(buf) {
    var bytes = new Uint8Array(buf);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }
  btn.addEventListener("click", function () {
    errEl.textContent = "";
    btn.disabled = true;
    fetch(${beginPath}, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }).then(function (res) {
      return res.json().then(function (opts) {
        if (!res.ok) throw new Error(opts.error || "Passkey sign-in unavailable.");
        return navigator.credentials.get({
          publicKey: {
            challenge: b64uToBuf(opts.challenge),
            rpId: opts.rpId,
            userVerification: "preferred",
            timeout: 60000
          }
        }).then(function (cred) {
          if (!cred || !cred.response) throw new Error("No passkey selected.");
          return fetch(${finishPath}, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              challenge: opts.challenge,
              credentialId: bufToB64u(cred.rawId),
              clientDataJSON: bufToB64u(cred.response.clientDataJSON),
              authenticatorData: bufToB64u(cred.response.authenticatorData),
              signature: bufToB64u(cred.response.signature)
            })
          });
        });
      });
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) throw new Error(body.error || "Sign-in failed.");
        window.location.replace("/");
      });
    }).catch(function (e) {
      errEl.textContent = e && e.message ? e.message : "Sign-in failed.";
      btn.disabled = false;
    });
  });
})();
</script>
</body>
</html>`;
}

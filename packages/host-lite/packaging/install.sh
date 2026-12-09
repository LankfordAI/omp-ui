#!/usr/bin/env bash
# Install the omp-ui lite fleet member (issue #1010). v1: linux-x64 only.
# Env: OMP_UI_LITE_VERSION pin an exact version; OMP_UI_LITE_CHANNEL=nightly for the nightly train.
set -euo pipefail

BIN_NAME="omp-ui-lite"
REPO="LankfordAI/omp-ui"
CHANNEL="${OMP_UI_LITE_CHANNEL:-stable}"
DEST_BIN="${HOME}/.local/bin/${BIN_NAME}"
LIB_DIR="${HOME}/.local/lib/${BIN_NAME}"

fail() { echo "omp-ui-lite install: $*" >&2; exit 1; }

usage() {
  cat <<EOF
Usage: install.sh [options]

Options:
  --service            Install and start the systemd user unit (~/.config/systemd/user/${BIN_NAME}.service).
  --root <dir>         Add an allowed project root to OMP_UI_LITE_PROJECT_ROOTS in service.env
                       (repeatable; must be an absolute path other than /).
  -h, --help           Show this help and exit.

Environment:
  OMP_UI_LITE_VERSION  Pin an exact release version (e.g. 0.40.0 or nightly).
  OMP_UI_LITE_CHANNEL  Release channel (default: stable; set nightly for trunk builds).
EOF
}

validate_ceiling() {
  case "$1" in
    observe|dispatch|manage|full|terminal) ;;
    *) fail "invalid --ceiling value '$1' (expected one of: observe, dispatch, manage, full, terminal)" ;;
  esac
}

validate_root() {
  local raw="$1"
  [ -n "${raw}" ] || fail "--root requires a non-empty absolute path"
  case "${raw}" in
    /*) ;;
    *) fail "invalid --root value '${raw}' (must be an absolute path starting with /)" ;;
  esac
  local norm="${raw}"
  while [ "${norm}" != "/" ] && [ "${norm%/}" != "${norm}" ]; do
    norm="${norm%/}"
  done
  [ "${norm}" != "/" ] || fail "invalid --root value '${raw}' (filesystem root / is not allowed)"
  case "${norm}" in
    *:*) fail "invalid --root value '${raw}' (path must not contain ':')" ;;
  esac
  printf '%s' "${norm}"
}

INSTALL_SERVICE=0
CEILING=""
PROJECT_ROOTS=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --service)
      INSTALL_SERVICE=1
      shift
      ;;
    --ceiling)
      [ "$#" -ge 2 ] || fail "--ceiling requires a value"
      validate_ceiling "$2"
      echo "omp-ui-lite install: warning: --ceiling is deprecated and ignored (personal fleet grants full access to joined peers)" >&2
      shift 2
      ;;
    --ceiling=*)
      val="${1#--ceiling=}"
      validate_ceiling "${val}"
      echo "omp-ui-lite install: warning: --ceiling is deprecated and ignored (personal fleet grants full access to joined peers)" >&2
      shift
      ;;
    --root)
      [ "$#" -ge 2 ] || fail "--root requires a directory path"
      norm_root="$(validate_root "$2")"
      if [ -n "${PROJECT_ROOTS}" ]; then
        PROJECT_ROOTS="${PROJECT_ROOTS}:${norm_root}"
      else
        PROJECT_ROOTS="${norm_root}"
      fi
      shift 2
      ;;
    --root=*)
      norm_root="$(validate_root "${1#--root=}")"
      if [ -n "${PROJECT_ROOTS}" ]; then
        PROJECT_ROOTS="${PROJECT_ROOTS}:${norm_root}"
      else
        PROJECT_ROOTS="${norm_root}"
      fi
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unknown option: $1 (run with --help for usage)"
      ;;
  esac
done

os="$(uname -s)"; arch="$(uname -m)"
[ "${os}" = "Linux" ] || fail "v1 supports Linux only (detected ${os}). Build from source: npm ci && npm run bundle -w @omp-ui/host-lite && node packages/host-lite/dist/cli.js serve"
[ "${arch}" = "x86_64" ] || fail "v1 ships linux-x64 only (detected ${arch}). Build from source as above."

if [ -n "${OMP_UI_LITE_VERSION:-}" ]; then
  if [ "$OMP_UI_LITE_VERSION" = "nightly" ]; then
    tag="nightly"
    version="nightly"
  else
    version="${OMP_UI_LITE_VERSION#v}"
    tag="v${version}"
  fi
else
  if [ "$CHANNEL" = "nightly" ]; then
    tag="nightly"
    version="nightly"
  else
    tag="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
      | grep -o '"tag_name": *"[^"]*"' | head -1 | sed 's/.*"\(v\{0,1\}[^"]*\)"$/\1/')" || true
    [ -n "${tag:-}" ] || fail "could not resolve the latest ${CHANNEL} release; pin OMP_UI_LITE_VERSION"
    version="${tag#v}"
    tag="v${version}"
  fi
fi

base="https://github.com/${REPO}/releases/download/${tag}"
echo "Installing omp-ui-lite ${version} (${os}-${arch})"
mkdir -p "${HOME}/.local/bin" "$LIB_DIR"
curl -fsSL "${base}/${BIN_NAME}-linux-x64" -o "${DEST_BIN}.tmp"
curl -fsSL "${base}/${BIN_NAME}-linux-x64.sha256" -o "${DEST_BIN}.tmp.sha256"
# Asset names must match what release-artifacts publishes for host-lite (integration step E);
# adjust both sides together if the naming changes.
[ "$(sha256sum "${DEST_BIN}.tmp" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "${DEST_BIN}.tmp.sha256")" ] \
  || fail "checksum mismatch for ${BIN_NAME}-linux-x64"
# node-pty stays ADJACENT, not embedded (SEA native-module constraint): the unit sets NODE_PATH.
curl -fsSL "${base}/host-lite-node-pty-linux-x64.tgz" -o "$LIB_DIR/node-pty.tgz" || fail "missing node-pty asset"
tar -xzf "$LIB_DIR/node-pty.tgz" -C "$LIB_DIR" && rm "$LIB_DIR/node-pty.tgz"
chmod 0755 "${DEST_BIN}.tmp" && mv "${DEST_BIN}.tmp" "$DEST_BIN" && rm "${DEST_BIN}.tmp.sha256"

if [ -n "${CEILING}" ] || [ -n "${PROJECT_ROOTS}" ]; then
  DATA_DIR="${HOME}/.local/share/${BIN_NAME}"
  ENV_FILE="${DATA_DIR}/service.env"
  mkdir -p -m 0700 "${DATA_DIR}"
  chmod 0700 "${DATA_DIR}"
  (
    umask 077
    : > "${ENV_FILE}.tmp"
    if [ -n "${CEILING}" ]; then
      printf 'OMP_UI_LITE_CEILING=%s\n' "${CEILING}" >> "${ENV_FILE}.tmp"
    fi
    if [ -n "${PROJECT_ROOTS}" ]; then
      printf 'OMP_UI_LITE_PROJECT_ROOTS=%s\n' "${PROJECT_ROOTS}" >> "${ENV_FILE}.tmp"
    fi
    chmod 0600 "${ENV_FILE}.tmp"
    mv "${ENV_FILE}.tmp" "${ENV_FILE}"
  )
  echo "Wrote service environment: ${ENV_FILE}"
fi

if [ "${INSTALL_SERVICE}" -eq 1 ]; then
  UNIT_DIR="${HOME}/.config/systemd/user"
  UNIT_FILE="${UNIT_DIR}/${BIN_NAME}.service"
  mkdir -p "${UNIT_DIR}"
  cat <<'UNIT' > "${UNIT_FILE}"
[Unit]
Description=omp-ui lite fleet member
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=%h/.local/bin/omp-ui-lite serve
Restart=on-failure
RestartSec=5
# node-pty ships ADJACENT to the SEA binary (native module, not embeddable):
Environment=NODE_PATH=%h/.local/lib/omp-ui-lite/node_modules
EnvironmentFile=-%h/.local/share/omp-ui-lite/service.env
# Honest OS-user trust boundary: no hardening that breaks node-pty spawn trees.
NoNewPrivileges=true

[Install]
WantedBy=default.target
UNIT

  if command -v loginctl >/dev/null 2>&1; then
    if ! loginctl enable-linger "$(id -un)" 2>/dev/null; then
      echo "omp-ui-lite install: warning: could not enable linger via loginctl; user service may stop on logout" >&2
    fi
  else
    echo "omp-ui-lite install: warning: loginctl not found; user service may stop on logout" >&2
  fi

  systemctl --user daemon-reload
  systemctl --user enable --now "${BIN_NAME}"

  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if "${DEST_BIN}" status >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done

  echo ""
  echo "Installed: ${DEST_BIN}"
  echo "Service enabled and started: ${UNIT_FILE}"
  if join_url="$("${DEST_BIN}" token --url 2>/dev/null)" && [ -n "${join_url}" ]; then
    echo "Pairing URL: ${join_url}"
    echo "Join from an owner app: Settings → Remote instances → paste the URL above."
  else
    echo "Run '${DEST_BIN} token --url' once the service finishes starting to print the pairing URL."
  fi
else
  cat <<EOF

Installed: ${DEST_BIN}
Next steps:
  1. ${DEST_BIN} status        # shows bind/port; serve first-run prints the join URL
  2. run in foreground now:    OMP_UI_LITE_HOME=~/.local/share/omp-ui-lite ${DEST_BIN} serve
  3. or install as a service:  re-run install.sh --service, or copy packaging/omp-ui-lite.service to
     ~/.config/systemd/user/, then:
       loginctl enable-linger "\$(id -un)"   # survives logout (required on servers)
       systemctl --user daemon-reload && systemctl --user enable --now omp-ui-lite
  4. join it from an owner app: Settings → Remote instances → paste the printed URL.
EOF
fi

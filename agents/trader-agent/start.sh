#!/bin/sh
# Container entrypoint. With SELLER_SIGNER=agent-wallet, signs the mm CLI in
# once: its session lives in $MM_HOME on the volume and the refresh token
# rotates, so later starts reuse the saved session instead of MM_CLI_TOKEN.
set -eu

if [ "${SELLER_SIGNER:-}" = "agent-wallet" ]; then
  : "${MM_HOME:=/data/mm-home}"
  mkdir -p "$MM_HOME"
  export MM_HOME
  if ! HOME="$MM_HOME" mm doctor --json 2>/dev/null | grep -q '"authenticated": *true'; then
    if [ -z "${MM_CLI_TOKEN:-}" ]; then
      echo "SELLER_SIGNER=agent-wallet, but there is no saved mm session and MM_CLI_TOKEN is not set" >&2
      exit 1
    fi
    echo "Signing in the Agent Wallet CLI"
    HOME="$MM_HOME" mm login --token "$MM_CLI_TOKEN" --json >/dev/null
  fi
  if ! HOME="$MM_HOME" mm doctor --json 2>/dev/null | grep -q '"initialized": *true'; then
    HOME="$MM_HOME" mm init --wallet server-wallet --json >/dev/null
  fi
fi

exec node src/main.ts

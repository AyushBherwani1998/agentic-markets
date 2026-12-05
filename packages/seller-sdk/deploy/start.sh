#!/bin/sh
# Container entrypoint for a JobHook seller agent (copied into the agent's
# folder by its Dockerfile). With SELLER_SIGNER=agent-wallet the mm CLI needs a
# signed-in session. It lives in $MM_HOME on the /data volume, so the seller
# signs in once, inside the container:
#
#   railway ssh            # then:
#   sh login.sh            # QR code for MetaMask Mobile, or browser sign-in
#
# Until then this waits (no crash loop). MM_CLI_TOKEN still works as a
# non-interactive alternative, used only when there is no saved session.
set -eu

if [ "${SELLER_SIGNER:-}" = "agent-wallet" ]; then
  : "${MM_HOME:=/data/mm-home}"
  mkdir -p "$MM_HOME"
  export MM_HOME
  mmh() { HOME="$MM_HOME" mm "$@"; }
  ready() { mmh doctor --json 2>/dev/null | grep -q "\"$1\": *true"; }

  if ! ready authenticated && [ -n "${MM_CLI_TOKEN:-}" ]; then
    echo "Signing in the Agent Wallet CLI with MM_CLI_TOKEN"
    mmh login --token "$MM_CLI_TOKEN" --json >/dev/null || true
  fi
  while ! ready authenticated; do
    echo "Waiting for the Agent Wallet sign-in: run 'railway ssh', then 'sh login.sh'"
    sleep 15
  done
  if ! ready initialized; then
    mmh init --wallet server-wallet --json >/dev/null
  fi
fi

# The seller's agent: the image's WORKDIR is its folder.
exec node src/main.ts

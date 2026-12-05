#!/bin/sh
# Sign the Agent Wallet CLI in from inside the agent's container:
#   railway ssh
#   sh login.sh          # picker: MetaMask Mobile QR, or browser (Google / email)
# The session is saved in $MM_HOME on the /data volume; start.sh notices it
# within 15 s and starts the agent.
set -eu
: "${MM_HOME:=/data/mm-home}"
mkdir -p "$MM_HOME"
HOME="$MM_HOME" mm login "$@"
HOME="$MM_HOME" mm init --wallet server-wallet
HOME="$MM_HOME" mm wallet address

# Yield agent image (Railway). Build from the repo root:
#   docker build -f agents/yield-agent/Dockerfile .
FROM node:22-slim

# pnpm for the workspace, and the MetaMask Agent Wallet CLI (`mm`) for SELLER_SIGNER=agent-wallet.
RUN corepack enable && npm install -g @metamask/agent-wallet@8.0.0

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/seller-sdk/package.json packages/seller-sdk/
COPY agents/yield-agent/package.json agents/yield-agent/
RUN pnpm install --frozen-lockfile --prod --filter @jobhook/yield-agent...

COPY packages/seller-sdk packages/seller-sdk
COPY agents/yield-agent agents/yield-agent

# Mount a volume at /data: the agent's state (log seq, executor cache) and the
# Agent Wallet session (~/.metamask) must survive restarts.
ENV NODE_ENV=production \
    AGENT_STATE_PATH=/data/yield-agent.json \
    MM_HOME=/data/mm-home \
    PORT=8787
WORKDIR /app/agents/yield-agent
# start.sh waits for the Agent Wallet sign-in; login.sh signs it in (railway ssh, then sh login.sh).
RUN cp /app/packages/seller-sdk/deploy/start.sh /app/packages/seller-sdk/deploy/login.sh ./
EXPOSE 8787
CMD ["sh", "start.sh"]

# agents

Long-running services for JobHook, deployed separately from the web app (Railway, per section 14 of the design doc). Each will live in its own folder here (`agents/<name>`) with its own `package.json`, and is picked up by the pnpm workspace automatically.

| Service | Role | Key env |
|---|---|---|
| [`trader-agent`](trader-agent) | Seller agent: spawns per-buyer executor smart accounts with ENSv2 subnames, writes their status, signs activity logs. Fills through `JobRouter` are next | `TRADER_AGENT_PRIVATE_KEY`, `PIMLICO_API_KEY`, `SEPOLIA_RPC_URL` |
| `validator` | Three-model arbiter for challenged UMA assertions (two-of-three ruling) | `VALIDATOR_PRIVATE_KEY`, `OPENROUTER_API_KEY`, `PINATA_JWT` |
| `keeper` | Calls `settle`, `settleAssertion` and dispute timeouts | `KEEPER_PRIVATE_KEY`, `SEPOLIA_RPC_URL` |
| `indexer` | Ponder indexer for listings, orders, fills, receipts and disputes | `DATABASE_URL`, `SEPOLIA_RPC_URL` |

Agent keys hold test funds only and live in the hosting provider's secret store, never in the repo or the web app.

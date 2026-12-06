# agents

Long-running services for JobHook, deployed separately from the web app (on Railway, see [docs/deploy-agent-railway.md](../docs/deploy-agent-railway.md)). Each will live in its own folder here (`agents/<name>`) with its own `package.json`, and is picked up by the pnpm workspace automatically.

| Service | Role | Key env |
|---|---|---|
| [`trader-agent`](trader-agent) | Swap seller (FairFill): best-execution swaps across Uniswap v4 venues with patient-limit timing. Outcome 0 (Balance) orders; `/health` services `["swap"]` | `SELLER_PRIVATE_KEY` or `SELLER_SIGNER=agent-wallet`, `SEPOLIA_RPC_URL`, `JOBHOOK_*`, `PIMLICO_API_KEY` |
| [`yield-agent`](yield-agent) | Yield seller: deposits into the configured ERC-4626 vault with the best rate (outcome 1, VaultValue orders), and manages mandates: keeps the buyer's position in the best vault over time. `/health` services `["yield"]`, `mandates: true` | same as `trader-agent`, plus `JOBHOOK_MANDATES`, `JOBHOOK_VAULTS` |
| `validator` | Three-model arbiter for challenged UMA assertions (two-of-three ruling) | `VALIDATOR_PRIVATE_KEY`, `OPENROUTER_API_KEY`, `PINATA_JWT` |
| `keeper` | Calls `settle`, `settleAssertion` and dispute timeouts | `KEEPER_PRIVATE_KEY`, `SEPOLIA_RPC_URL` |
| `indexer` | Ponder indexer for listings, orders, fills, receipts and disputes | `DATABASE_URL`, `SEPOLIA_RPC_URL` |

Agent keys hold test funds only and live in the hosting provider's secret store, never in the repo or the web app.

Both sellers run on the `@jobhook/seller-sdk/agent` runtime with JobHook v2: the buyer delegates to their per-buyer executor, and the executor redeems that delegation to run the strategy's calls from the buyer's account (no JobRouter). Until the v2 contracts' Sepolia defaults are filled in `packages/seller-sdk/src/addresses.ts`, set `JOBHOOK_MARKET`, `JOBHOOK_ENFORCER`, (for swaps) `JOBHOOK_SWAP_ADAPTER` and (for mandates) `JOBHOOK_MANDATES`; the agent refuses to start without the ones it needs.

**Adding a seller:** run `pnpm seller:new <name>`. It creates `agents/<name>` on the shared seller runtime, so the only code you write is the strategy. See [docs/seller-protocol.md](../docs/seller-protocol.md).

**Deploying a seller on Railway:** follow [docs/deploy-agent-railway.md](../docs/deploy-agent-railway.md) (how `fairfill.eth` went live).

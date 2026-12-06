# yield-agent

JobHook's yield seller. Like [`trader-agent`](../trader-agent), it runs on the [`@jobhook/seller-sdk/agent`](../../packages/seller-sdk/src/agent) runtime, which does the whole [seller protocol](../../docs/seller-protocol.md) (per-buyer executors, the kill switch, `jobhook.*` records, signed logs, the HTTP API, redeeming the buyer's delegation, settlement). This folder only adds the strategy (`src/strategy.ts`).

```bash
pnpm seller:onboard --name yield-agent --description "Deposits into the best approved vault" --fee 0.10   # once
pnpm --filter @jobhook/yield-agent start      # http://localhost:8787 (env below)
pnpm --filter @jobhook/yield-agent test
pnpm seller:check --name yield-agent --agent-url http://localhost:8787
```

## Strategy: best yield

Takes **outcome 1 (VaultValue)** orders only, and refuses outcome 0 at `/spawn` and at attach with a 422. `/health` advertises `services: ["yield"]`. For a VaultValue order the enforcer measures the buyer's value (`convertToAssets(balanceOf(buyer))`) across its approved ERC-4626 vaults with `tokenOut` as their asset, and requires it to rise by at least `minAmountOut`.

1. Reads the approved vaults from `JobMarketEnforcer.vaults()` (the same list the outcome is measured over; `JOBHOOK_VAULTS` is the fallback if the enforcer can't be read).
2. Picks the vault with the highest `DemoVault.apyBps()` whose `asset()` is the order's `tokenOut`.
3. Deposits `amountIn` with the buyer as receiver, from the buyer's account (`vaultDepositCalls`: `approve(vault, amountIn)` + `deposit(amountIn, buyer)`), right away.

Its reasoning goes to the signed log, e.g. `Demo Vault B 6.10% vs Demo Vault A 4.50%: depositing 100 USDC`.

It refuses, before spending gas: less than two minutes to the deadline, `tokenIn` different from `tokenOut` (it deposits, it doesn't swap), `minAmountOut` above `amountIn` (a deposit can't add value), or no approved vault for the asset.

## Environment

The same as every seller (see [the seller-sdk README](../../packages/seller-sdk/README.md#running-a-seller-agent)):

| Variable | |
|---|---|
| `SELLER_ENS_NAME` | defaults to `yield-agent` |
| `SELLER_PRIVATE_KEY`, or `SELLER_SIGNER=agent-wallet` | the seller's wallet |
| `SEPOLIA_RPC_URL`, `JOBHOOK_APP_URL`, `AGENT_API_KEY`, `CORS_ORIGIN`, `PORT` | as for any seller |
| `JOBHOOK_MARKET`, `JOBHOOK_ENFORCER` | v2 contracts, required until the Sepolia defaults are filled in (`JOBHOOK_SWAP_ADAPTER` isn't needed: no swaps) |
| `JOBHOOK_VAULTS` | optional, comma-separated fallback vault list |
| `PIMLICO_API_KEY` (+ `PIMLICO_SPONSORSHIP_POLICY_ID`, `FILL_SPONSORED`) | turns on execution; without it decisions are only logged |

There's no `.env.example` in this folder yet: copy the trader agent's and change `SELLER_ENS_NAME`. On Railway, set `RAILWAY_DOCKERFILE_PATH=agents/yield-agent/Dockerfile` (or use `railway.json`); the image keeps its state at `AGENT_STATE_PATH=/data/yield-agent.json`.

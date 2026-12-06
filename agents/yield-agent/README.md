# yield-agent

JobHook's yield seller. Like [`trader-agent`](../trader-agent), it runs on the [`@jobhook/seller-sdk/agent`](../../packages/seller-sdk/src/agent) runtime, which does the whole [seller protocol](../../docs/seller-protocol.md) (per-buyer executors, the kill switch, `jobhook.*` records, signed logs, the HTTP API, redeeming the buyer's delegation, settlement, mandate runs and fee collection). This folder only adds the strategy (`src/strategy.ts`).

```bash
pnpm seller:onboard --name yield-agent --description "Keeps your USDC in the best vault" --fee 0.10 --mandate-fee 2.40   # once
pnpm --filter @jobhook/yield-agent start      # http://localhost:8787 (env below)
pnpm --filter @jobhook/yield-agent test
pnpm seller:check --name yield-agent --agent-url http://localhost:8787
```

## Vaults

The vaults it considers come from config, `JOBHOOK_VAULTS` (comma-separated; DemoVaultA/B from `packages/contracts/deployments/sepolia/jobhook-contracts.json`). There is no on-chain vault list: JobMarketEnforcer has no venue registry, and it values the buyer's shares in **every** call target of an execution that answers ERC-4626 `asset()` with the order's asset. So any ERC-4626 vault works. Rates come from `DemoVault.apyBps()`; a vault without it has an unknown rate and is never picked or moved out of, unless `YIELD_UNKNOWN_APY_BPS` gives it one.

## One-off orders: best yield

Takes **outcome 1 (VaultValue)** orders only, and refuses outcome 0 at `/spawn` and at attach with a 422. `/health` advertises `services: ["yield"]`.

1. Reads the configured vaults.
2. Picks the vault with the highest `apyBps()` whose `asset()` is the order's `tokenOut`.
3. Deposits `amountIn` with the buyer as receiver, from the buyer's account (`vaultDepositCalls`: `approve(vault, amountIn)` + `deposit(amountIn, buyer)`), right away.

Its reasoning goes to the signed log, e.g. `Demo Vault B 6.10% vs Demo Vault A 4.50%: depositing 100 USDC`. It refuses, before spending gas: less than two minutes to the deadline, `tokenIn` different from `tokenOut` (it deposits, it doesn't swap), `minAmountOut` above `amountIn` (a deposit can't add value), or no configured vault with a known rate for the asset.

## Mandates: keep the position in the best vault

A mandate ([seller protocol, section 8](../../docs/seller-protocol.md#8-mandates)) lets the agent manage the buyer's position until the mandate ends. `/health` shows `mandates: true`; list a price per day with `--mandate-fee`. Each time the mandate's `minInterval` has passed, `manage` looks at the buyer's shares in every configured vault (valued with `previewRedeem`) and their idle asset, and returns at most one batch:

- **Rebalance**: a vault other than the best that holds shares and pays at least `YIELD_REBALANCE_BPS` (default 50 bps) less is emptied with `redeem(shares, buyer, buyer)`, and what it pays is deposited into the best vault.
- **Top up**: idle asset is deposited into the best vault until the whole managed position reaches the mandate's `cap`. The contract caps each run's outflow at `cap`; the agent also keeps the total at most `cap` ("manage up to cap"). Less than 0.01 of the asset isn't worth a run.
- Otherwise nothing (`null`): no transaction.

So the first run deposits `min(idle, cap)` into the best vault, and later runs move the position when another vault becomes better by the threshold. Any value lost to vault rounding is charged to the buyer's loss budget (`maxLoss`). The runtime simulates each run first, stops when the mandate ends or is cancelled, and collects the streamed fee (which buys the agent token).

## Environment

The same as every seller (see [the seller-sdk README](../../packages/seller-sdk/README.md#running-a-seller-agent)):

| Variable | |
|---|---|
| `SELLER_ENS_NAME` | defaults to `yield-agent` |
| `SELLER_PRIVATE_KEY`, or `SELLER_SIGNER=agent-wallet` | the seller's wallet |
| `SEPOLIA_RPC_URL`, `JOBHOOK_APP_URL`, `AGENT_API_KEY`, `CORS_ORIGIN`, `PORT` | as for any seller |
| `JOBHOOK_MARKET`, `JOBHOOK_ENFORCER`, `JOBHOOK_MANDATES` | v2 contracts, required until the Sepolia defaults are filled in (`JOBHOOK_SWAP_ADAPTER` isn't needed: no swaps) |
| `JOBHOOK_VAULTS` | the ERC-4626 vaults to consider, comma-separated |
| `YIELD_REBALANCE_BPS` | mandates: the rate gain that justifies moving the position (default 50) |
| `YIELD_UNKNOWN_APY_BPS` | rate to assume for a vault without `apyBps()` (default: unknown, skipped) |
| `MANDATE_COLLECT_MIN_USDC` | collect a mandate's streamed fee once this much is earned (default 1; also daily and when the mandate is over) |
| `PIMLICO_API_KEY` (+ `PIMLICO_SPONSORSHIP_POLICY_ID`, `FILL_SPONSORED`) | turns on execution; without it decisions are only logged |

There's no `.env.example` in this folder yet: copy the trader agent's and change `SELLER_ENS_NAME`. On Railway, set `RAILWAY_DOCKERFILE_PATH=agents/yield-agent/Dockerfile` (or use `railway.json`); the image keeps its state at `AGENT_STATE_PATH=/data/yield-agent.json`.

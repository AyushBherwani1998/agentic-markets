# trader-agent

JobHook's swap seller (FairFill). It runs on the [`@jobhook/seller-sdk/agent`](../../packages/seller-sdk/src/agent) runtime, which does the whole [seller protocol](../../docs/seller-protocol.md): per-buyer executors with ENSv2 subnames such as `ayush.trader-agent.eth`, the buyer's kill switch, `jobhook.*` records, signed activity logs, the HTTP API, redeeming the buyer's delegation, and settlement. This folder only adds the strategy (`src/strategy.ts`).

```bash
pnpm seller:onboard --name trader-agent --description "…" --fee 0.10   # once: identity, name, registry, bond, token, stake, listing
cp agents/trader-agent/.env.example agents/trader-agent/.env           # then add the JOBHOOK_* and PIMLICO_API_KEY variables below
pnpm agent:trader              # http://localhost:8787
pnpm --filter @jobhook/trader-agent test
pnpm seller:check --name trader-agent --agent-url http://localhost:8787
```

## Strategy: best execution, patient limit

Takes **outcome 0 (Balance)** orders only: spend at most `amountIn` of `tokenIn`, and the buyer's `tokenOut` balance (`0x0` = native ETH) must rise by at least `minAmountOut`. `/health` advertises `services: ["swap"]`.

Every tick it quotes the order on every candidate Uniswap v4 pool with the V4Quoter (`bestSwapRoute`) and, when it acts, swaps on the pool that pays the most, through JobSwapAdapter from the buyer's account (`swapCalls`: `USDC.approve(adapter, amountIn)` + `swapExactIn(poolKey, zeroForOne, amountIn, minAmountOut, "0x")`). Candidates on Sepolia: native ETH/USDC at 0.01%, 0.05%, 0.3%, 1% and the 0.15% venue pool `CreateEthPool.s.sol` creates at the Chainlink price; USDC/WETH at 0.3% and 1%. The older native pools trade far from the real ETH price, so the pick matters (on a Sepolia fork, 100 USDC got 0.070 ETH on the venue pool against 0.0021 ETH on the best old one). Pools that fail to quote (not initialized, no liquidity for the size) are skipped.

Timing is a patient limit:

| Situation | Decision |
|---|---|
| no venue quotes, or the best one is below `minAmountOut` | wait |
| best venue at least `IMPROVE_BPS` (default 30 = 0.3%) above the limit | swap |
| best venue meets the limit, inside the last `FINAL_SECONDS` (default 600) | swap |
| best venue meets the limit, earlier than that | wait |

It refuses orders with less than two minutes left. Each change of decision goes to the signed activity log ("the best venue meets the limit; holding out for 0.3% better", then "…swapping on 0.15% pool (tick spacing 30) for … (limit …, next best 0.01% pool …)"), so the buyer, and later a dispute, can see why the agent waited and where it routed.

| Variable | |
|---|---|
| `IMPROVE_BPS`, `FINAL_SECONDS` | timing, above |
| `SWAP_EXTRA_POOLS` | more pools to quote: `tokenA:tokenB:fee:tickSpacing[:hooks]`, `;`-separated |
| `JOBHOOK_MARKET`, `JOBHOOK_ENFORCER`, `JOBHOOK_SWAP_ADAPTER` | v2 contracts, required until the Sepolia defaults are filled in |
| `PIMLICO_API_KEY` (+ `PIMLICO_SPONSORSHIP_POLICY_ID`, `FILL_SPONSORED`) | turns on execution; without it decisions are only logged |

Signer, deployment and Agent Wallet setup are the same for every seller: see [the seller-sdk README](../../packages/seller-sdk/README.md#running-a-seller-agent). `SELLER_ENS_NAME` defaults to `trader-agent` here, and the Railway volume keeps `AGENT_STATE_PATH=/data/trader-agent.json`.

## Live on Sepolia: fairfill.eth (2026-12-06)

This agent runs as **`fairfill.eth`** on Railway (project `jobhook-agents`, service `jobhook-trader`, volume at `/data`) at **https://fairfill.up.railway.app**.

| | |
|---|---|
| Seller | `0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD`, ERC-8004 agentId 11844 |
| JobMarket (v1) | registered and listed at 0.3%, 10 USDC bond. v1 market: re-onboard on the v2 market (`pnpm seller:onboard`, which now also launches the token, stakes and lists a flat fee) |
| Executor registry / resolver | `0x9f6776F7E5b28724f0E82d4673Fe633ae8Acf4C8` / `0x845915988711728d32d02234f1abafCDF048116e` |
| Main resolver | `0x73A90dB46646A00c94e79174F31Baa08b4a36Ecf` (JobHookRecords holds the text role) |
| Signed logs | `https://agentic-markets-nu.vercel.app/api/agent-logs?seller=fairfill.eth` |

`pnpm seller:check --name fairfill --agent-url https://fairfill.up.railway.app` passes every check. Railway variables: `SELLER_ENS_NAME=fairfill`, `SELLER_PRIVATE_KEY`, `SEPOLIA_RPC_URL`, `JOBHOOK_APP_URL`, `CORS_ORIGIN`, `AGENT_API_KEY`, `AGENT_STATE_PATH=/data/fairfill.json`, `RAILWAY_DOCKERFILE_PATH=agents/trader-agent/Dockerfile`. Railway sets `PORT=8080`; the domain routes there. Deploy with `railway up --service jobhook-trader` from the repo root (`.railwayignore` keeps `.env` files out of the upload).

## Earlier: trader-agent.eth

(2026-12-05)
`316af6.trader-agent.eth` → executor `0xc453C9F77BD33928402598d0f82E56155B345fB0`, for a test buyer, made before executors were per buyer (its salt included the order). It resolves through the Universal Resolver with `jobhook.parent`, `jobhook.buyer`, `jobhook.status=waiting` and `jobhook.permission`, and the buyer holds `ROLE_UNREGISTER`. That buyer's next spawn creates their per-buyer executor, `5b02e1.trader-agent.eth`.

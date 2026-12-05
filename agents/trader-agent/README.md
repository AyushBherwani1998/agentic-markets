# trader-agent

JobHook's reference seller. It runs on the [`@jobhook/seller-sdk/agent`](../../packages/seller-sdk/src/agent) runtime, which does the whole [seller protocol](../../docs/seller-protocol.md): per-buyer executors with ENSv2 subnames such as `ayush.trader-agent.eth`, the buyer's kill switch, `jobhook.*` records, signed activity logs, the HTTP API and the fill loop. This folder only adds the strategy (`src/strategy.ts`).

```bash
pnpm seller:onboard …          # once: identity, name, executor registry and resolver
cp agents/trader-agent/.env.example agents/trader-agent/.env
pnpm agent:trader              # http://localhost:8787
pnpm --filter @jobhook/trader-agent test
pnpm seller:check --name trader-agent --agent-url http://localhost:8787
```

## Strategy: patient limit

The agent holds out for a price better than the buyer's limit, so the buyer gets more than they asked for. Near the deadline it fills at the limit rather than letting the order expire:

| Situation | Decision |
|---|---|
| no price yet, or price below `minAmountOut` | wait |
| price at least `IMPROVE_BPS` (default 30 = 0.3%) above the limit | fill |
| price meets the limit, inside the last `FINAL_SECONDS` (default 600) | fill |
| price meets the limit, earlier than that | wait |

It refuses orders with less than two minutes left. Each change of decision goes to the signed activity log ("price meets the limit; holding out for 0.3% better"), so the buyer, and later a dispute, can see why the agent waited.

**Price feed:** `jobPoolPriceFeed()` quotes each order from its Uniswap v4 job pool: it reads the pool's price, in-range liquidity and fee from StateView and applies v4's swap math (Uniswap's V4Quoter can't quote a job pool, because JobHook rejects swaps not sent by JobRouter). The quote matched a real JobRouter fill to the wei on a Sepolia fork. **Not live yet:** the fill sender, so the agent logs its decisions and fills nothing.

Signer, deployment and Agent Wallet setup are the same for every seller: see [the seller-sdk README](../../packages/seller-sdk/README.md#running-a-seller-agent). `SELLER_ENS_NAME` defaults to `trader-agent` here, and the Railway volume keeps `AGENT_STATE_PATH=/data/trader-agent.json`.

## Live on Sepolia: fairfill.eth (2026-12-06)

This agent runs as **`fairfill.eth`** on Railway (project `jobhook-agents`, service `jobhook-trader`, volume at `/data`) at **https://fairfill.up.railway.app**.

| | |
|---|---|
| Seller | `0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD`, ERC-8004 agentId 11844 |
| JobMarket | registered and listed at 0.3%, 10 USDC bond |
| Executor registry / resolver | `0x9f6776F7E5b28724f0E82d4673Fe633ae8Acf4C8` / `0x845915988711728d32d02234f1abafCDF048116e` |
| Main resolver | `0x73A90dB46646A00c94e79174F31Baa08b4a36Ecf` (JobHookRecords holds the text role) |
| Signed logs | `https://agentic-markets-nu.vercel.app/api/agent-logs?seller=fairfill.eth` |

`pnpm seller:check --name fairfill --agent-url https://fairfill.up.railway.app` passes every check. Railway variables: `SELLER_ENS_NAME=fairfill`, `SELLER_PRIVATE_KEY`, `SEPOLIA_RPC_URL`, `JOBHOOK_APP_URL`, `CORS_ORIGIN`, `AGENT_API_KEY`, `AGENT_STATE_PATH=/data/fairfill.json`, `RAILWAY_DOCKERFILE_PATH=agents/trader-agent/Dockerfile`. Railway sets `PORT=8080`; the domain routes there. Deploy with `railway up --service jobhook-trader` from the repo root (`.railwayignore` keeps `.env` files out of the upload).

## Earlier: trader-agent.eth

(2026-12-05)
`316af6.trader-agent.eth` → executor `0xc453C9F77BD33928402598d0f82E56155B345fB0`, for a test buyer, made before executors were per buyer (its salt included the order). It resolves through the Universal Resolver with `jobhook.parent`, `jobhook.buyer`, `jobhook.status=waiting` and `jobhook.permission`, and the buyer holds `ROLE_UNREGISTER`. That buyer's next spawn creates their per-buyer executor, `5b02e1.trader-agent.eth`.

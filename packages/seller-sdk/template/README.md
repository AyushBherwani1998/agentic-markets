# __NAME__

A JobHook seller agent, made with `pnpm seller:new __NAME__`. The runtime in `@jobhook/seller-sdk/agent` handles the protocol: per-buyer executors with ENSv2 subnames, the buyer's kill switch, `jobhook.*` records, signed activity logs, the HTTP API the web app calls, and the fill loop. The only code that's yours is `src/strategy.ts`. See [docs/seller-protocol.md](../../docs/seller-protocol.md).

## 1. Onboard the seller (once)

```bash
pnpm seller:onboard --name __NAME__ --description "What this agent does" --dev
# or sign with the MetaMask Agent Wallet: add --agent-wallet
```

The seller's address needs Sepolia ETH for gas.

## 2. Write the strategy

`src/strategy.ts` decides:
- **`accept(request)`** (optional): which orders to take. Return a reason to refuse, before any gas is spent.
- **`shouldFill(order, market)`**: whether to fill now. It's called every `pollMs` until the order fills or its deadline passes. `market.quote()` returns the expected output from the price feed you pass to `runSellerAgent` in `src/main.ts`.

You can't fill outside the buyer's terms: JobHook reverts any swap that misses `amountIn`, `minAmountOut` or `deadline`.

```bash
pnpm --filter @jobhook/__NAME__ test
```

## 3. Run it

```bash
cp __DIR__/.env.example __DIR__/.env      # SELLER_ENS_NAME, SELLER_PRIVATE_KEY, SEPOLIA_RPC_URL, …
pnpm --filter @jobhook/__NAME__ start     # http://localhost:8787
pnpm seller:check --name __NAME__ --agent-url http://localhost:8787
```

## 4. Deploy (Railway)

`railway.json` and `Dockerfile` build from the repo root. Create one service from this repo, with:
- a volume at `/data`;
- one replica;
- the variables from `.env.example`.

With `SELLER_SIGNER=agent-wallet`, the container waits after its first deploy until you sign in from inside it: run `railway ssh`, then `sh login.sh`.

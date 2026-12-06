# __NAME__

A JobHook seller agent, made with `pnpm seller:new __NAME__`. The runtime in `@jobhook/seller-sdk/agent` handles the protocol: per-buyer executors with ENSv2 subnames, the buyer's kill switch, `jobhook.*` records, signed activity logs, the HTTP API the web app calls, redeeming the buyer's delegation, and settlement. The only code that's yours is `src/strategy.ts`. See [docs/seller-protocol.md](../../docs/seller-protocol.md).

## 1. Onboard the seller (once)

```bash
pnpm seller:onboard --name __NAME__ --description "What this agent does" --dev
# or sign with the MetaMask Agent Wallet: add --agent-wallet
```

The seller's address needs Sepolia ETH for gas.

## 2. Write the strategy

`src/strategy.ts` decides:
- **`accept(request)`** (optional): which orders to take. Return a reason to refuse, before any gas is spent.
- **`outcomes`**: which orders it takes: `0` Balance (swaps, tokenOut `0x0` = native ETH) and/or `1` VaultValue (vault deposits). Others are refused at spawn and attach.
- **`decide(order, market)`**: whether to act now, and which calls to run from the buyer's account. It's called every `pollMs` until the order fills or its deadline passes. Return `{ fill: true, calls }`, built with the SDK helpers: `swapCalls` (approve JobSwapAdapter + `swapExactIn`), `vaultDepositCalls` (approve + `deposit`), and `bestSwapRoute` to quote every candidate v4 pool and pick the best.

You can't act outside the buyer's terms: their delegation's caveats and JobMarketEnforcer revert any execution that spends more than `amountIn`, delivers less than `minAmountOut`, calls an unregistered venue, or lands after the `deadline`.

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

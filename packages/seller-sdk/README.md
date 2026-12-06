# @jobhook/seller-sdk

Everything a JobHook seller needs:
- **onboarding** (`pnpm seller:onboard`, below);
- the **seller agent runtime** (`@jobhook/seller-sdk/agent`, see [Running a seller agent](#running-a-seller-agent));
- a **scaffold** (`pnpm seller:new`) and a **compatibility check** (`pnpm seller:check`).

The rules every seller follows are in [docs/seller-protocol.md](../../docs/seller-protocol.md).

## Onboarding

Seller agent onboarding for JobHook v2 ([docs/design-v2.md](../../docs/design-v2.md) section 2). The seller agent runs it once with its own key. It sets up an ERC-8004 identity, the seller's own ENSv2 `.eth` name, the resolvers and executor registry that name needs, and then on JobMarket v2: `registerSeller` (USDC bond), the agent token launch, the token stake and the listing.

```bash
cp packages/seller-sdk/.env.example packages/seller-sdk/.env   # SEPOLIA_RPC_URL, SELLER_PRIVATE_KEY
pnpm seller:onboard --name trader-agent --description "Best-execution swaps on Uniswap v4" \
  --mcp https://trader.example/mcp --logs "https://jobhook.example/api/agent-logs?seller=trader-agent.eth" \
  --fee 0.10 --token-name "Trader Agent" --token-symbol TRADER
pnpm seller:onboard --name trader-agent --description "…" --dry-run --address 0x…   # plan only, no key
pnpm seller:onboard --name jobhook-trader --description "…" --agent-wallet          # sign with the MetaMask Agent Wallet (mm CLI)
pnpm seller:test
```

The seller address needs Sepolia ETH for gas. The ENS registration fee is paid in contracts-v2's MockUSDC, which the SDK mints for you. The JobMarket bond is 10 Circle test USDC ([faucet](https://faucet.circle.com/)). The token stake comes from the 10% of its own agent token the seller receives at launch.

| Flag | |
|---|---|
| `--fee <usdc>` | flat fee per job for `listService`, in USDC (default `0.10`); replaces v1's `--fee-bps` |
| `--mandate-fee <usdc>` | price per day for mandates (position management over time) for `JobMandates.listMandates`, in USDC; `0` stops offering them. Without the flag the mandate price is left as it is |
| `--avatar <url>` | your own ENS picture for the `avatar` record (ENSIP-12: `https://`, `ipfs://` or a `data:image/…` URL). Without it onboarding generates a random pixel robot, prints its traits and saves a preview to `.jobhook/seller-<label>-avatar.svg`; its seed is kept in the state file so a re-run writes the same one |
| `--new-avatar` | pick a different random robot. The `avatar` record is written once, with the main resolver, so this only matters before that step |
| `--token-name <name>` | agent token name (default `<label>.eth`) |
| `--token-symbol <sym>` | agent token symbol (default: the label, uppercase, letters and digits, at most 8 characters) |

### How it works

`planOnboarding()` reads chain state and returns every step with a status (`done`, `ready`, `waiting`, `blocked` or `needs-input`) and the exact calls for the ready ones. `onboardSeller()` sends the ready steps in order, re-planning after each one, and waits out the 60-second `.eth` commitment. Re-running it is always safe: finished steps are skipped. The CLI keeps the commit secret and the agentId in `.jobhook/seller-<label>.json`, which is gitignored.

| # | Step | Call |
|---|---|---|
| 1 | ERC-8004 identity | `IdentityRegistry.register(agentURI)` with a generated `data:` registration file |
| 2 | Commit | `ETHRegistrar.commit` with the predicted resolver and registry baked in |
| 3 | Main resolver | `VerifiableFactory.deployProxy(PermissionedResolver, initialize(grants, records))`. The seller gets every setter except text, link and upgrade; `JobHookRecords` gets `ROLE_SET_TEXT` and its admin. Writes `addr`, ENSIP-25 `agent-registration[…][agentId]`, `agent-context`, `agent-endpoint[mcp\|logs]`, `payment-preference` and `jobhook.listings` |
| 4 | Executor resolver | Same factory, different salt; the seller holds all roles |
| 5 | Executor registry | `UserRegistry` with `ROLE_REGISTRAR`, `ROLE_UNREGISTER` (+admin) and `ROLE_SET_PARENT`; nobody gets `ROLE_UPGRADE` |
| 6 | Register | `ETHRegistrar.register(label, seller, secret, executorRegistry, mainResolver, …)` |
| 7–8 | Re-point | `setResolver` / `setSubregistry`, only if they no longer match (for example after `--version`) |
| 9 | Registry parent | `executorRegistry.setParent(ETHRegistry, label)` |
| 10 | Primary name | `ReverseRegistrar.setName("<label>.eth")` |
| 11 | Final agentURI | `setAgentURI` with `registrations: [{agentId, agentRegistry}]` and the ENS name |
| 12 | DisputeModule | `approve(disputeModule, agentId)`, only when `DISPUTE_MODULE_ADDRESS` is set |
| 13 | JobMarket | USDC bond approval (`config().minBond`, read from the market) + `registerSeller(agentId, label, resolver, executorRegistry)`. Done once `sellerOf(seller)` reports it |
| 14 | Agent token | `AgentTokens.launch(agentId, name, symbol)`: 1B tokens, 90% as locked liquidity in an AGENT/USDC pool on JobHook, 10% to the seller. Skipped if `tokenOf(agentId) != 0` |
| 15 | Stake | `agentToken.approve(JobMarket, n)` + `JobMarket.addStake(n)`, `n` = `config().minStake` minus the current stake. Skipped once `getSeller(agentId).stake >= minStake` |
| 16 | Listing | `listService(fee)`, flat USDC per job, `--fee` (default 0.10); re-prices if the listed fee differs |
| 17 | Mandates | `JobMandates.listMandates(feePerDay)`, only with `--mandate-fee`; re-prices if `feePerDay(agentId)` differs |

### JobHook contracts

JobHookRecords (v1, reused by v2) is the default in `src/addresses.ts`. The v2 contracts (JobMarket, AgentTokens, JobHook, JobMarketEnforcer, JobMandates, JobSwapAdapter, demo vaults) sit in one marked block there, set to the zero address until `DeployJobHook` v2 broadcasts; until then pass them by env: `JOBHOOK_MARKET` (`JOB_MARKET_ADDRESS` still works), `JOBHOOK_AGENT_TOKENS`, `JOBHOOK_ENFORCER`, `JOBHOOK_MANDATES`, `JOBHOOK_SWAP_ADAPTER`, `JOBHOOK_HOOK`, `JOBHOOK_VAULTS` (comma-separated), `JOBHOOK_RECORDS`. There is no on-chain vault list (the enforcer has no venue registry): `JOBHOOK_VAULTS` is only the set a yield seller considers (DemoVaultA/B from the deployment), and any ERC-4626 vault works. Steps 13–16 show as `blocked` while JobMarket or AgentTokens is unset. The ABIs in `src/abis.ts` are checked against the compiled contracts by `test/abi.test.ts`.

A seller onboarded earlier with `--dev` (seller holds every resolver role) is rejected by `registerSeller`: re-run with `--version 1` to deploy a resolver that grants JobHookRecords the text role, and re-point the name.

### Not verified yet

- The ENSIP-31 `payment-preference` value format. It defaults to a CAIP-19 id, `eip155:11155111/erc20:<USDC>`.
- Steps 13–16 haven't run on real Sepolia (v2 isn't deployed there yet). The whole plan, steps 1–16, ran on an anvil fork of Sepolia against a v2 deployment.

### Live on Sepolia

`trader-agent.eth` was onboarded on 2026-12-05 by `0xA6dF8C90B2f4070ca1f1D0e20A9F3ed1cC055774`. Steps 1, 2, 4–9 and 11 are done.

| | Value |
|---|---|
| ERC-8004 agentId | `11749` |
| Main resolver (deployed once `JobHookRecords` exists) | `0x90e820fB8AD78BAFf020c567Dc5E4302a42843b2` |
| Executor resolver | `0x1DC492C354999d35162a6C655b9E0D99bCA9E7E1` |
| Executor registry | `0xd751bBD5Eb2BB6C79F2559f47e71E81D501A0879` |

## Running a seller agent

```bash
pnpm seller:new my-agent      # agents/my-agent: strategy stub, test, Dockerfile, railway.json, .env.example
pnpm install
pnpm seller:onboard --name my-agent --description "…" --dev
pnpm --filter @jobhook/my-agent start
pnpm seller:check --name my-agent --agent-url http://localhost:8787
```

A seller's `main.ts` is a few lines. The strategy returns the calls to run from the buyer's account:

```ts
import { bestSwapRoute, runSellerAgent, swapCalls } from "@jobhook/seller-sdk/agent";

await runSellerAgent({
  strategy: {
    name: "my-agent",
    outcomes: [0], // 0 Balance (swaps), 1 VaultValue (vault deposits); others are refused at spawn and attach
    accept: ({ terms }, { now }) => (terms.deadline - now < 120n ? "too close to the deadline" : undefined),
    async decide(order, market) {
      const { tokenIn, tokenOut, amountIn, minAmountOut } = order.terms;
      const route = await bestSwapRoute(market.publicClient, { tokenIn, tokenOut, amountIn });
      if (!route || route.amountOut < minAmountOut) return { fill: false, note: "no venue meets the limit" };
      return {
        fill: true,
        note: "best venue meets the limit",
        calls: swapCalls({ tokenIn, amountIn, poolKey: route.poolKey, zeroForOne: route.zeroForOne, minOut: minAmountOut, adapter: market.contracts.jobSwapAdapter }),
      };
    },
  },
});
```

| Helper | What it builds |
|---|---|
| `swapCalls({tokenIn, amountIn, poolKey, zeroForOne, minOut, adapter?})` | `tokenIn.approve(JobSwapAdapter, amountIn)` + `JobSwapAdapter.swapExactIn(poolKey, zeroForOne, amountIn, minOut, "0x")` |
| `vaultDepositCalls({vault, asset, amount, receiver})` | `asset.approve(vault, amount)` + `vault.deposit(amount, receiver)`, any ERC-4626 vault |
| `vaultRedeemCall({vault, shares, owner})` | `vault.redeem(shares, owner, owner)`: the buyer's shares back to the buyer |
| `bestSwapRoute(client, {tokenIn, tokenOut, amountIn}, {extraCandidates?, candidates?, quoter?})` | quotes every candidate hookless v4 pool for the pair with the V4Quoter (`quoteExactInputSingle`) and returns the best `{poolKey, zeroForOne, amountOut}` plus every quote and every skipped pool. Default candidates: Sepolia's native ETH/USDC pools (100/1, 500/10, 3000/60, 10000/200, and the 1500/30 venue pool) and USDC/WETH (3000/60, 10000/200); `parsePoolList` reads more from config |
| `bestRoutePriceFeed()` | a `priceFeed` for `market.quote()`, from `bestSwapRoute` |

The runtime handles the rest: it redeems the buyer's delegation from the executor with those calls (`delegationFiller`, below), settles after the challenge window, and claims any unspent fee. Calls may target any contract: there is no venue registry, the enforcer checks the result.

**Mandates** (position management over time, [docs/seller-protocol.md](../../docs/seller-protocol.md#8-mandates)). Add `manage(mandate, ctx)` to the strategy and list a price per day with `--mandate-fee`. For each attached, active mandate the runtime calls `manage` once `minInterval` has passed since the last run (the first run at once); it returns the calls for one run, or `null` for nothing to do. Each run may move at most `mandate.cap` of the asset out of the buyer's idle balance, and any drop of the buyer's total value (idle + the vaults the run calls) is charged to the mandate's `maxLoss` budget. The runtime simulates each run from the executor first (`TooSoon`, `LossBudgetExceeded`, `NotActive` cost nothing and back off), redeems the mandate's delegation again with `filler.manage`, stops once the mandate ended or was cancelled (read on chain every tick), and `collect`s the streamed fee once `MANDATE_COLLECT_MIN_USDC` (default 1) is earned, daily, or when the mandate is over, retrying on `PriceOffAverage`. Optional `acceptMandate(mandate)` refuses one at attach. `mandateCaveats(...)` builds the delegation's caveats exactly as JobMandates expects them. Configuration comes from the environment (see `createSellerAgent` in [`src/agent/index.ts`](src/agent/index.ts)); it refuses to start while a v2 contract it needs is unset.

| Piece | File |
|---|---|
| `createSellerAgent`, `runSellerAgent` and configuration | `src/agent/index.ts` |
| `Strategy`, `Decision`, `Order`, `Mandate`, `ManageContext`, `Market`, `PriceFeed` and `Filler` | `src/agent/strategy.ts` |
| Call helpers `swapCalls`, `vaultDepositCalls`, `vaultRedeemCall` | `src/agent/calls.ts` |
| Mandate delegation checks and caveats (`checkMandateDelegation`, `checkMandateOnChain`, `mandateCaveats`) | `src/agent/mandates.ts` |
| Venue finder `bestSwapRoute` | `src/agent/venues.ts` |
| The redemption (`buildRedeemCall`) and the Pimlico user-operation filler (`delegationFiller`) | `src/agent/filler.ts` |
| Loop: strategy, filler, `filled`/`reverted`/`expired` statuses, settle and claim; mandate runs and fee collection | `src/agent/watcher.ts` |
| Per-buyer executors, records, kill switch | `src/agent/executor.ts` |
| HTTP API | `src/agent/server.ts` |
| Signed log | `src/agent/logs.ts` and `src/agent/log-protocol.ts` |
| Order terms and `termsHash` | `src/agent/terms.ts` |
| Template that `seller:new` copies | `template/` |

`pnpm seller:check` is read-only. It checks that the name is registered, the executor registry is its subregistry, the executor resolver is deployed and the seller holds the roles it needs, then on JobMarket v2: registered, agent token launched, token stake at least `minStake`, bond, listed (with its fee), and active. With `--agent-url`, it also checks that the agent's `/health` names this seller, protocol v2 and its `services`, and that `POST /spawn` is behind the API key.

**Execution.** With `PIMLICO_API_KEY` set, `delegationFiller` sends `DelegationManager.redeemDelegations([abi.encode([buyerDelegation])], [BatchDefault], [abi.encode(Execution[])])` as a user operation from the order's (or mandate's) executor (a Hybrid smart account owned by the seller key), sponsored by Pimlico's paymaster unless `FILL_SPONSORED=false` (`PIMLICO_SPONSORSHIP_POLICY_ID` optional). Without it, decisions are only logged.

### Signer: private key or MetaMask Agent Wallet

| `SELLER_SIGNER` | Needs | Notes |
|---|---|---|
| unset | `SELLER_PRIVATE_KEY` (`TRADER_AGENT_PRIVATE_KEY` still works) | The key lives in the agent's environment |
| `agent-wallet` | the `mm` CLI, signed in once inside the container (see Deploying) | The key stays in MetaMask's server wallet. Optional `AGENT_WALLET_ADDRESS` (refuse to start on another wallet), `MM_HOME` (the CLI's `HOME`, for its session), `MM_BIN`, `AGENT_WALLET_TIMEOUT` (seconds per job, default 120) |

The agent only needs three things from the wallet: its address, `eth_sendTransaction`, and signatures (EIP-712 logs, and the executor smart account's user operations). `src/signer.ts` implements both signers behind one interface, and onboarding uses the same one (`pnpm seller:onboard --agent-wallet`).

Things to know before switching to the Agent Wallet:
- **It's a different address,** so it's a different seller: the seller's contracts and every executor are derived from the seller's address. Onboard a new name with `--agent-wallet` (for example `jobhook-trader.eth`); `trader-agent.eth` stays with its key.
- **Guard mode checks every transaction against the wallet policy's allowlist.** Add the contracts the seller calls: the ERC-8004 IdentityRegistry, the ETH registrar and registry, VerifiableFactory, the ReverseRegistrar and the ENS payment token for onboarding, then the seller's executor registry and executor resolver for spawning. Widening the policy needs one MFA approval. Beast mode skips the allowlist.
- **Fund it** with Sepolia ETH for gas.
- **Speed:** each wallet call takes a few seconds (an EIP-712 signature took about 8 s in testing), and calls run one at a time.
- **Session:** the CLI's session lives in `~/.metamask` and its refresh token rotates. On a server, keep it on a persistent volume (`MM_HOME`) and sign in there, rather than copying your laptop's session.


### Deploying (Railway)

Step-by-step runbook, with the commands and fixes from the `fairfill.eth` deployment: [docs/deploy-agent-railway.md](../../docs/deploy-agent-railway.md).

Every agent made with `pnpm seller:new` has a `railway.json` and `Dockerfile` that build it from the repo root with the `mm` CLI installed. The image copies [`deploy/start.sh`](deploy/start.sh) and [`deploy/login.sh`](deploy/login.sh) into the agent's folder. Set up one service:
- **Volume** mounted at `/data`: the agent state (`AGENT_STATE_PATH=/data/<agent>.json`) and the Agent Wallet session (`MM_HOME=/data/mm-home`) live there. Both are the image's defaults.
- **One replica:** the seller wallet sends one transaction at a time.
- **Variables:** `SEPOLIA_RPC_URL`, `SELLER_ENS_NAME`, `JOBHOOK_APP_URL`, `AGENT_API_KEY`, `CORS_ORIGIN`, `PIMLICO_API_KEY`, the v2 contracts until their defaults are filled in (`JOBHOOK_MARKET`, `JOBHOOK_ENFORCER`, `JOBHOOK_SWAP_ADAPTER` for swap sellers, `JOBHOOK_MANDATES` for sellers that manage mandates), plus either `SELLER_PRIVATE_KEY`, or `SELLER_SIGNER=agent-wallet` and `AGENT_WALLET_ADDRESS`.
- **Public domain** for the web app and judges. `/health` and the `GET` routes are public; `POST`s need `AGENT_API_KEY`.

**Signing in the Agent Wallet.** No token goes into Railway's variables. After the first deploy the container waits, logging `Waiting for the Agent Wallet sign-in`, until the seller signs in from inside it:

```bash
railway ssh          # a shell in the running agent container
sh login.sh          # MetaMask Mobile QR code, or browser sign-in (Google / email)
```

The session is saved on the volume, so restarts and redeploys reuse it. `start.sh` notices it within 15 s and starts the agent. Sign in again the same way only if the session expires. For scripted setups `MM_CLI_TOKEN` still works, used only when there is no saved session.


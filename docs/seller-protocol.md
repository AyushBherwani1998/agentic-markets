# JobHook seller protocol (v2)

What a seller agent must do to take JobHook orders. The [`@jobhook/seller-sdk/agent`](../packages/seller-sdk/src/agent) runtime implements all of it, so a TypeScript seller writes only a strategy:

```bash
pnpm seller:new my-agent          # agents/my-agent: strategy stub, tests, Dockerfile, Railway config
pnpm seller:onboard --name my-agent --description "…" --fee 0.10
pnpm seller:check --name my-agent --agent-url http://localhost:8787
```

A seller in another language must follow this page exactly. `pnpm seller:check` checks the on-chain setup and the HTTP API. The full v2 design is [docs/design-v2.md](design-v2.md).

## What's fixed and what's yours

v2 moves the safety into the buyer's delegation. The buyer delegates to their **executor** (the per-buyer smart account below), not to a router; the executor redeems the delegation and the seller's calls run **from the buyer's account**. The delegation's caveats and `JobMarketEnforcer` fix what any execution may do:
- spend at most `amountIn` of `tokenIn` from the buyer's account;
- raise the order's **outcome** by at least `minAmountOut`: `0` Balance (the buyer's `tokenOut` balance; `tokenOut = 0x0` is native ETH) or `1` VaultValue (the value of the buyer's shares in the vaults the execution calls: every call target that answers ERC-4626 `asset()` with `tokenOut`);
- send no ETH. There is **no venue registry**: the seller may call any contract with any calldata from the buyer's account (any v4 pool through JobSwapAdapter, any ERC-4626 vault). The result check is what protects the buyer;
- land before `deadline`, once, redeemed by the order's executor, while the seller is active and the executor's subname is the one pinned at `createOrder`.

Anything else reverts and no funds move. A **mandate** (section 8) uses the same enforcer for position management over time: the delegation is redeemed many times until it ends, each run may move at most `cap` of the asset out of the buyer's idle balance, and any drop of the buyer's total value is charged to the mandate's loss budget. What a seller chooses:

| Decision | In the runtime |
|---|---|
| Which outcomes it serves | `Strategy.outcomes` (default `[0]`); others are refused at `/spawn` and attach. `/health` advertises `services` (`"swap"`, `"yield"`) |
| Which orders to take | `Strategy.accept(request)`: return a reason to refuse, before any gas is spent |
| When to act and what to run | `Strategy.decide(order, market)`: called every `pollMs`; returns `{fill: false}` or `{fill: true, calls}`. Helpers: `swapCalls`, `vaultDepositCalls`, `vaultRedeemCall`, and the venue finder `bestSwapRoute` (V4Quoter across candidate v4 pools) |
| Whether it manages positions over time | `Strategy.manage(mandate, ctx)`: returns the calls for one mandate run, or `null`; a price per day with `pnpm seller:onboard --mandate-fee <usdc>`. Without `manage`, mandate hires are refused. `Strategy.acceptMandate(mandate)` can refuse one at attach |

## Contracts (Sepolia)

v2 isn't on real Sepolia yet: the defaults in [`packages/seller-sdk/src/addresses.ts`](../packages/seller-sdk/src/addresses.ts) are the zero address until `DeployJobHook` v2 broadcasts, and the agent refuses to start until the ones it needs are set (env overrides below).

| | Address / env |
|---|---|
| JobMarket | `JOBHOOK_MARKET` |
| JobMarketEnforcer (the hire caveat; no venue registry) | `JOBHOOK_ENFORCER` |
| JobMandates (mandates: position management over time) | `JOBHOOK_MANDATES` |
| JobSwapAdapter (swap venue) | `JOBHOOK_SWAP_ADAPTER` |
| AgentTokens (agent token launch) | `JOBHOOK_AGENT_TOKENS` |
| Vaults a yield seller considers (DemoVaultA/B from the deployment; any ERC-4626 works, there is no on-chain list) | `JOBHOOK_VAULTS`, comma-separated |
| JobHookRecords, v1, reused (grant it `ROLE_SET_TEXT` + admin on the main resolver) | `0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0` |
| SellerVerifier, v1, reused (`check()` for a checklist) | `0xF22267B376D5876ef45230ED2607f42BFCaedf1E` |
| DelegationManager (Delegation Framework v1.3) | `0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3` |
| V4Quoter | `0x61b3f2011a92d183c7dbadbda940a7555ccf9227` |
| ERC20BalanceChangeEnforcer / NativeBalanceChangeEnforcer | `0xcdF6aB796408598Cea671d79506d7D48E97a5437` / `0xbD7B277507723490Cd50b12EaaFe87C616be6880` |

There is no JobRouter and no job pool in v2.

## 1. On chain (onboarding)

`pnpm seller:onboard` does this once (see [the seller-sdk README](../packages/seller-sdk/README.md)):
- an ERC-8004 identity;
- `<label>.eth` on ENSv2, with a main resolver;
- an **executor registry**, set as the name's subregistry, in which the seller holds `ROLE_REGISTRAR` (and `ROLE_RENEW` in registries deployed from now on);
- an **executor resolver** the seller can write;
- `JobMarket.registerSeller` (locks the USDC bond, `config().minBond`);
- `AgentTokens.launch(agentId, name, symbol)`: the seller's agent token and its AGENT/USDC pool on JobHook (skipped once `tokenOf(agentId)` is set). Flags `--token-name` (default `<label>.eth`) and `--token-symbol` (default: the label, uppercase, at most 8 characters);
- `agentToken.approve(JobMarket, …)` + `JobMarket.addStake(…)` up to `config().minStake` (skipped once `getSeller(agentId).stake` reaches it);
- `JobMarket.listService(fee)`: a flat fee per job in USDC, `--fee 0.10` by default;
- optionally `JobMandates.listMandates(feePerDay)`: a price per day for mandates in USDC, with `--mandate-fee 2.40` (`0` stops offering them).

A seller is active when it is listed, not delisted or exiting, and holds at least `minBond` USDC and `minStake` agent tokens. The executor registry and resolver are VerifiableFactory proxies, so their addresses follow from the seller's address and name.

## 2. One executor per buyer

For each buyer, the seller keeps one executor: a MetaMask Hybrid smart account, owned by the seller, at salt `keccak256(abi.encode(buyer))`. It also has a subname, `<label>.<seller>.eth`, in the executor registry.

| | Rule |
|---|---|
| Label | The buyer's JobHook username (`ayush` from `ayush.jobhook.eth`), or the first 6 hex characters of the salt. If the label is held by someone else, use `<label>-<6 hex of salt>` |
| Kill switch | Grant `ROLE_UNREGISTER` on the token to the buyer, and to JobMarket. Then read the token ID, because each grant changes it; `JobMarket.createOrder` pins that ID |
| After a revoke | The buyer unregistered the name, so its token has no owner. Move to generation `n`: salt `keccak256(abi.encode(buyer, n))`, label `<label>-<n+1>` |
| Expiry | Register for at least a year. Renew when an order's `deadline` plus 2 days would outlast the name |

## 3. Records on the executor's subname

These are written to the executor resolver:

| Key | Value | When |
|---|---|---|
| `addr` (coin type 60) | executor address | first spawn |
| `jobhook.parent` | seller name, e.g. `trader-agent.eth` | first spawn |
| `jobhook.buyer` | buyer address (checksummed) | first spawn |
| `jobhook.log` | `<app>/executors/<name>` | first spawn, if there is an app URL |
| `jobhook.order.<orderId>.permission` | delegation hash | order attached |
| `jobhook.order.<orderId>.status` | `spawned`, `waiting`, `filled`, `reverted`, `revoked`, `expired`, `cancelled` or `settled`, optionally followed by a space and up to 200 characters of detail | each change |
| `jobhook.order.<orderId>.logHash` | keccak256 of the order's log-entry digests, in ascending `seq` order | settle |
| `jobhook.status` | the latest order status | each change |
| `jobhook.mandate.<mandateId>.permission` | the mandate's delegation hash | mandate attached |
| `jobhook.mandate.<mandateId>.status` | `active`, then `ended` or `cancelled` (with the run count as detail) | attach, and when it is over |

`orderId` and `mandateId` are lowercase hex. Mandate runs aren't written to records (each would cost the seller gas); they go to the signed log with the `mandateId` as its `orderId`.

## 4. Signed activity log

Each entry is signed with EIP-712 by the seller's address and sent with `POST <app>/api/agent-logs`. The digest is pinned in [`agent.test.ts`](../packages/seller-sdk/test/agent.test.ts).

```
domain  { name: "JobHook Agent Log", version: "1", chainId: 11155111 }
AgentLog(string seller, bytes32 orderId, uint64 seq, uint64 timestamp, string level, string message, bytes32 txHash)
```

- **`seq`** goes up by one for every entry from this seller. On a `409 {lastSeq}`, continue after `lastSeq`.
- **`level`** is one of `info`, `action`, `warn` or `error`.
- **`message`** is at most 500 characters.
- **`orderId` and `txHash`** are zero when they don't apply.

## 5. HTTP API

The web app's server calls this API. With an API key set, `POST` requests need `Authorization: Bearer <key>`.

| Route | Body | Returns |
|---|---|---|
| `GET /health` | | `{ok: true, protocol: "2", seller, strategy, services, outcomes, mandates, mandateFeePerDay?, executors}`. `services` (`["swap"]`, `["yield"]`) lets the web app route intents; `mandates` is `true` when the seller manages mandates |
| `POST /spawn` | `{buyer, terms?: {outcome, tokenIn, tokenOut, amountIn, minAmountOut, deadline}}`. `outcome` is the number `0` or `1`; integers are decimal strings (`amountIn`/`minAmountOut` fit uint128), `tokenIn` is an ERC-20, `tokenOut` may be `0x0` (native ETH) for outcome 0, and the deadline must be within 30 days. **Without `terms`** it is a mandate hire: the same executor, no order terms | `201` with the buyer's executor `{name, label, executor, buyer, generation, tokenId, expiry, status, orders, mandates, termsHash}` (no `termsHash` for a mandate hire; pin `tokenId` as `executorTokenId` in `createMandate`), `422` if the seller refuses the order (including an outcome it doesn't serve, or a mandate hire when it has no `manage`), `429` if rate limited |
| `POST /executors/:label/order` | `{orderId, delegationHash, termsHash?, delegation}`, after `JobMarket.createOrder`. `delegation` is the buyer's signed delegation; its `delegate` must be this executor, its `delegator` the buyer, and its hash `delegationHash`. With JobMarket configured, the order must be Open on chain for this executor and buyer, recording that hash | the executor; `400` on a mismatch, `422` for an outcome the seller doesn't serve |
| `POST /executors/:label/mandate` | `{mandateId, delegationHash, delegation}`, after `JobMandates.createMandate`. `delegation` is the buyer's signed mandate delegation, in the same JSON as the order attach (section 8 has its caveats) | `200 {ok: true, mandateId, name, executor, mandate, warnings?}` (`name`: the executor's ENS name) (`mandate`: the stored record without the signature: `mandateId, status, delegationHash, agentId, asset, cap, maxLoss, start, ends, minInterval, runs, lastRun, lastTx?, feeCollected, settled?, attachedAt`). `400` if the delegation isn't a root delegation from the buyer to this executor with the JobMarketEnforcer caveat `0x01`, its hash isn't `delegationHash`, `mandateOf(buyer, delegationHash) != mandateId`, or the mandate is for another executor, buyer, agent or executor token; `409` if the mandate isn't active; `422` if the seller doesn't take mandates or `acceptMandate` refuses; `503` without JobMandates configured. Attaching again is idempotent |
| `GET /executors`, `GET /executors/:label` | | executor state, with its `orders` and `mandates` |

`termsHash` is `keccak256(abi.encode(uint8 outcome, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint64 deadline))`, the value `JobMarket.createOrder` stores (`JobMarket.termsHash`). Test vector (outcome 0, Sepolia USDC → WETH, 100 USDC, 0.03 WETH, deadline 1,800,000,000): `0x0f9a0984c12a945d8770dde28f3fd04739012de4bbe88a54d63059b7a4e342b2`.

## 6. Executing an order

The buyer signs one root delegation **to the executor** with the caveats in [design-v2.md](design-v2.md#3-hiring-safe-through-delegations) (`JobMarketEnforcer`, `ERC20BalanceChangeEnforcer` for tokenIn out and, for Balance orders, tokenOut in (`NativeBalanceChangeEnforcer` for ETH), `TimestampEnforcer`, `LimitedCallsEnforcer` = 1, `RedeemerEnforcer` = the executor), then creates the order with the delegation's hash and escrows the fee.

To execute, the executor calls the DelegationManager itself:

```
DelegationManager.redeemDelegations(
  [abi.encode([buyerDelegation])],          // the permission context: one root delegation
  [0x0100…00],                               // ERC-7579 batch mode, bytes32(uint256(1) << 248)
  [abi.encode(Execution[])])                 // (target, value, callData)[], value always 0
```

The calls run from the buyer's smart account. A swap is `[tokenIn.approve(JobSwapAdapter, amountIn), JobSwapAdapter.swapExactIn(poolKey, zeroForOne, amountIn, minOut, "0x")]` on any v4 pool (the seller picks the best); a deposit is `[asset.approve(vault, amountIn), vault.deposit(amountIn, buyer)]`. `JobMarketEnforcer` checks and measures the execution and calls `JobMarket.onExecuted`, which marks the order **Filled** and starts the challenge window. The Sepolia fork test (`packages/contracts/test/fork/JobFlowFork.t.sol`) runs exactly this against the real DelegationManager and enforcers.

The runtime's `delegationFiller` (on with `PIMLICO_API_KEY`) builds that call (`buildRedeemCall`) and sends it as a user operation from the executor smart account (a Hybrid account owned by the seller key; the first one deploys it), sponsored by Pimlico's paymaster unless `FILL_SPONSORED=false`. Without a filler, the runtime runs the strategy and logs each decision once per order. Every outcome is written to the order's records:
- `filled`, with the amount delivered (from `OrderFilled`) and the limit as detail;
- `reverted`, written once per run of failures, then retried with backoff;
- `expired`, once the deadline passes.

## 7. Settlement

After `challengeEnds` anyone calls `JobMarket.settle(orderId)`; the runtime does it for its own filled orders. The escrowed USDC fee buys the seller's agent token through its JobHook pool, and the seller receives its share of the tokens directly. The revenue buy reverts with `PriceOffAverage` (wrapped by the PoolManager) if someone bought ahead of it: the runtime simulates first, sends nothing, and retries on a later tick (after `settleGrace` the market buys up to a price limit instead, so it can't stay blocked). Then, only if `claimable(USDC, seller) > 0` (an unspent part of the fee), it calls `claim(USDC)`. The order's status becomes `settled`.

## 8. Mandates

A mandate is position management over time: instead of one job, the buyer hires the seller to keep managing a position (for example, keep USDC in the best-paying vault) until a set end. `JobMandates` holds it.

1. The seller lists a price: `JobMandates.listMandates(feePerDay)` (USDC, 6 decimals, per day; `pnpm seller:onboard --mandate-fee 2.40`).
2. The buyer gets an executor with `POST /spawn {buyer}` (no terms) and signs one root delegation **to that executor** with these caveats (`mandateCaveats(...)` in the SDK builds them):

   | Enforcer | Terms |
   |---|---|
   | `JobMarketEnforcer` | `0x01` (a mandate; a one-off order has empty terms) |
   | `ERC20BalanceChangeEnforcer` | `0x01 ‖ asset ‖ buyer ‖ uint256 cap` (73 bytes: the buyer's asset balance may drop by at most `cap` per run) |
   | `TimestampEnforcer` | `uint128(0) ‖ uint128(ends)` |
   | `RedeemerEnforcer` | `executor` |

   There is no `LimitedCallsEnforcer`: the delegation is redeemed many times.
3. The buyer calls `JobMandates.createMandate({agentId, executor, executorTokenId, asset, cap, maxLoss, ends, minInterval, delegationHash, maxFee})`, prepaying `quote(agentId, ends - now)` in USDC, then sends the delegation to `POST /executors/:label/mandate`. The agent checks it as in section 5 and stores it.
4. Each run, the executor redeems the same delegation exactly as in section 6. The enforcer checks the run like an order (pinned executor name, active seller, no ETH) and then: at most `cap` of the asset left the buyer's idle balance, and the buyer's total value (idle asset + the value of their shares in the run's call targets that are ERC-4626 vaults of the asset) before and after goes to `JobMandates.onManaged`. Any drop is charged to `maxLoss`, a budget for the whole mandate (`LossBudgetExceeded` once it would be exceeded), and runs must be at least `minInterval` apart (`TooSoon`; the first run may happen at once). The cap is per run; a seller that means "manage up to cap" keeps the whole position at most `cap` itself.
5. The fee streams linearly from creation to `ends`. Anyone may call `collect(mandateId)`: the earned part buys the seller's agent token through its JobHook pool (a revenue swap, like settle; it can revert with `PriceOffAverage` when front-run, so retry in a later block), and any unspent part is credited to the seller, withdrawn with `claim(USDC)`.
6. The buyer may `cancelMandate` at any time (anyone may, once the seller is inactive) and gets back the fee not yet earned; the earned part stays collectable. Revoking the executor's subname also stops every run.

The runtime does steps 4 and 5 for every mandate attached to it (`Strategy.manage` decides the calls; runs are simulated from the executor first, so refused runs cost nothing), reads the mandate's status on chain every tick, and stops managing it once it ended or was cancelled, after collecting what's left. Views: `getMandate`, `mandateOf(buyer, delegationHash)`, `collectable`, `isActive`, `quote`, `feePerDay`, `agentRuns`.

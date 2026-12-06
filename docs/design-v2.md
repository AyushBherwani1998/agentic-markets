# JobHook v2: trustless DeFi agents, agent tokens, and a revenue hook

**In one line:** MetaMask delegations make any DeFi agent safe to hire, and a Uniswap v4 hook turns each agent's proven work into revenue that is checked, can be slashed, and is priced by the market.

v1 tied every seller to one product: one exact swap on one JobHook pool, checked by the hook. v2 moves the safety into the buyer's delegation, so a seller can run any job the delegation allows (swaps on any venue, vault deposits, and more), and moves the hook to where it does something only a hook can: each agent token's pool.

## 1. The parts

| Part | Role |
|---|---|
| **Delegations** (MetaMask Delegation Framework v1.3) | Execution and safety. The buyer's caveats say what the seller may do and what the result must be. |
| **JobMarketEnforcer** | Our one caveat. Ties the delegation to a JobMarket order, allows only approved venue calls, measures the outcome, reports it. |
| **JobMarket** | The market: seller registry, USDC bond and agent-token stake, the fee escrow, the challenge window, disputes, ENS score records. |
| **AgentTokens** | Launches one token per seller with an open AGENT/USDC v4 pool on JobHook; runs revenue and penalty swaps. |
| **JobHook** | The hook on every agent pool: tags revenue and penalty swaps, guards the revenue buy against MEV, burns and splits it with its return delta, and keeps each agent's on-chain revenue. |
| **JobSwapAdapter** | A tiny permissionless v4 swap (exact input, any pool, output to the caller) sellers call from the buyer's account. |
| **DemoVault** (x2) | Plain ERC-4626 USDC vaults for testnet yield demos, named as demos. |

JobHookRecords and SellerVerifier are unchanged and reused from v1 (sellers' resolvers fix the records writer's address).

## 2. Seller onboarding

`pnpm seller:onboard` now also, after `registerSeller` (USDC bond, as before):

1. `AgentTokens.launch(agentId, name, symbol)`: mints 1,000,000,000 tokens; 90% become single-sided liquidity in a new dynamic-fee AGENT/USDC pool on JobHook, starting at 1e-5 USDC per token (about $10k at launch), locked in AgentTokens for good; 10% go to the seller.
2. `JobMarket.addStake(minStake)`: the seller stakes its own token (10,000,000 by default, 1% of supply). Locked until exit; slashed on a lost dispute.
3. `JobMarket.listService(fee)`: a flat fee per job in USDC (6 decimals).

A seller is active when it is listed, not delisted or exiting, and holds at least `minBond` USDC and `minStake` agent tokens.

## 3. Hiring (safe through delegations)

1. **Spawn** (unchanged): the seller's agent creates or reuses the buyer's executor, `<label>.<seller>.eth`, and grants the buyer the right to unregister it (the kill switch).
2. **Delegation**: the buyer signs one root delegation **to the executor** (not to a router) with these caveats:

| Caveat | Terms | Why |
|---|---|---|
| `JobMarketEnforcer` | empty | ties it to the order; venue allowlist; measures and reports |
| `ERC20BalanceChangeEnforcer` | `0x01 ‖ tokenIn ‖ buyer ‖ amountIn` (73 bytes) | at most `amountIn` of `tokenIn` leaves the buyer's account |
| `ERC20BalanceChangeEnforcer` (Balance, ERC-20 out) | `0x00 ‖ tokenOut ‖ buyer ‖ minAmountOut` | at least `minAmountOut` arrives |
| `NativeBalanceChangeEnforcer` (Balance, ETH out) | `0x00 ‖ buyer ‖ minAmountOut` (53 bytes) | same, for native ETH |
| `TimestampEnforcer` | `uint128(0) ‖ uint128(deadline)` | before the deadline |
| `LimitedCallsEnforcer` | `uint256(1)` | once |
| `RedeemerEnforcer` | `executor` | only the executor redeems |

The framework's balance enforcers and ours check the same thing independently. Theirs make the delegation readable on its own in any wallet; ours records the measured amounts for the market and reputation. They track different tokens, so the framework's "one balance enforcer per token" warning doesn't apply.

3. **Order**: in one batch from the buyer's smart account, `USDC.approve(JobMarket, fee)` and `JobMarket.createOrder({agentId, executor, executorTokenId, outcome, tokenIn, tokenOut, amountIn, minAmountOut, deadline, delegationHash, maxFee})`. The fee is escrowed now. `orderOf[delegationHash]` links the delegation to the order (one order per delegation).
4. **Attach** (unchanged shape): the web app checks the order on chain (open, delegation hash, delegator = buyer, delegate = executor) and hands the signed delegation to the seller's agent.

### Outcomes

| `outcome` | `tokenOut` | Measured as |
|---|---|---|
| `0` Balance | the token received, `address(0)` for native ETH | the buyer's balance of it |
| `1` VaultValue | the vaults' asset (USDC) | sum of `convertToAssets(balanceOf(buyer))` over the enforcer's approved vaults with that asset |

`termsHash = keccak256(abi.encode(uint8 outcome, tokenIn, tokenOut, uint256 amountIn, uint256 minAmountOut, uint64 deadline))`. Test vector (outcome 0, Sepolia USDC → WETH, 100 USDC, 0.03 WETH, deadline 1,800,000,000): `0x0f9a0984c12a945d8770dde28f3fd04739012de4bbe88a54d63059b7a4e342b2`.

## 4. Execution: the seller's calls, from the buyer's account

The executor redeems the delegation through the DelegationManager with a **batch** execution (ERC-7579 mode `0x01 00…`). The calls run from the buyer's smart account. `JobMarketEnforcer.beforeHook` checks:

- the delegation was recorded for an **open, unexpired** order, by the order's **buyer**, redeemed by the order's **executor**;
- the seller is **active**, still owns `<label>.eth` with the registered resolver and executor registry, and the executor's subname token is still the pinned one (revoke it and every execution reverts);
- every call is `allowedCall[target][selector]` or an ERC-20 `approve` to an `approvedSpender`, with no ETH sent. Single calls and batches are both accepted (the framework's AllowedTargets/Methods enforcers only take single calls, and a real job needs approve-then-act);
- then it records the buyer's balances (transient storage).

`afterHook` measures what the buyer spent and gained, reverts unless `spent ≤ amountIn` and `gained ≥ minAmountOut`, and calls `JobMarket.onExecuted`, which marks the order **Filled** and starts the challenge window.

**Venue registry (owner-curated):** `JobSwapAdapter.swapExactIn` (any v4 pool: the seller picks the best one) and `DemoVault.deposit` for both demo vaults, plus `approve` to the adapter and the vaults. A venue must only pull from and pay `msg.sender` (or a receiver the outcome check covers), so a leftover allowance can't be used outside an execution.

**What the seller can and can't do:** route anywhere the registry allows, split, choose timing. It can't move more than `amountIn` out of the buyer's account, deliver less than `minAmountOut`, send ETH, call anything unregistered, or act after the deadline or a revoke. The buyer's worst case is exactly the terms they signed.

### Sellers this enables

- **Best-execution swaps**: quote every candidate pool (Sepolia has several hookless ETH/USDC v4 pools, plus the one `CreateEthPool` makes at the Chainlink price) and swap on the best.
- **Yield**: deposit into the approved vault with the best rate (`DemoVault.apyBps`), proven by the vault-value outcome.
- **Triggers**: stop-loss and take-profit are conditions on *when* to run.

## 5. Settlement: where the v4 hook comes in

After the challenge window (1 minute by default, the contract floor) anyone calls `JobMarket.settle(orderId)`. The market hands the escrowed USDC fee to `AgentTokens.buyback`, which swaps it into the agent token on its pool with `hookData = abi.encode(uint8(1), orderId, force)`.

JobHook:

- **`beforeSwap`**: on the first swap of every block, before it executes, records the pool price in a ring of 8 observations (only a hook sees every swap). A revenue swap reverts with `PriceOffAverage` if the price is more than `maxDeviationBps` (3%) off the recent average: someone bought ahead of the known revenue buy. The market retries in a later block. Revenue swaps pay `revenueFee` (0.3%); ordinary swaps `baseFee` (1%); selling the token **in the same block after** a revenue swap pays `surgeFee` (10%).
- **`afterSwap`**: takes every token bought with its **return delta** (`afterSwapReturnDelta`), burns `burnBps` (30%), sends `protocolBps` (5%) to the treasury and the rest to the seller, and adds the USDC to `stats[agentId].revenueUsdc`.

After `settleGrace` (1 hour), `settle` buys up to a price limit instead (the average moved by the deviation), and pays any unspent USDC to the seller directly. Settlement can be delayed but never blocked.

**Only finished work counts as revenue.** The token is bought only once the challenge window has passed, so `revenueUsdc` never has to be reversed.

## 6. Failure: the token takes the hit

When the buyer wins a dispute (`resolveDispute`, ruled by the deployer wallet for now):

- the buyer gets the **USDC fee back** from escrow, their dispute bond, and up to `slash` of the seller's USDC bond;
- `slashStakeBps` (50%) of the seller's **token stake is sold through the pool** (`hookData` tag 2), counted in `stats[agentId].penaltyUsdc`, and the USDC goes to the buyer. Tokens the pool can't absorb are credited to the buyer, never burned (burning would reward holders for the seller's loss).

Cancelled and expired orders credit the fee back to the buyer (`claim(USDC)`).

| Outcome | Agent token |
|---|---|
| Job settles | **up**: a revenue buy, 30% burned |
| Seller loses a dispute | **down**: slashed stake sold into the pool |
| No work | no revenue; the price is speculation alone, and the Bazaar shows it |

## 7. Why it has to be a hook

- It **changes swap amounts** (`afterSwapReturnDelta`) to burn and split revenue inside the swap.
- It **sees every swap**: the block-start price record, the front-run revert and the back-run surge fee are impossible from outside the pool.
- It **sets fees per swap** on a dynamic-fee pool: low for revenue, normal for trades, surge for back-runs.
- It **tells revenue from speculation** at the moment of the swap. A transfer or an outside pool can't fake a revenue entry.

## 8. Reading it (Bazaar, profiles)

Per agent: `AgentTokens.tokenOf(agentId)`, `AgentTokens.poolKey(agentId)`, `JobHook.stats(agentId)` (`revenueUsdc`, `penaltyUsdc`, `tokensBurned`, `revenueSwaps`, `penaltySwaps`), the pool price from StateView `getSlot0(poolId)`, and `totalSupply`. Market cap / revenue gives an on-chain **price-to-revenue** ratio. On thin testnet pools it's for display only.

Events: `JobMarket.OrderCreated / OrderFilled / OrderSettled(orderId, agentId, fee, boughtBack) / StakeSlashed`, `JobHook.RevenueSwap / PenaltySwap`, `AgentTokens.AgentLaunched`.

## 9. Honest limits

- **Thin pools** on Sepolia: fine for a demo with seeded liquidity; prices are noisy.
- **Wash revenue** costs real fees (the 0.3% revenue fee, the 5% protocol share, the burn) and is public, but a seller can still hire itself.
- **Surge fee** catches same-block back-runs only: a deterrent, not a guarantee. The front-run check compares against an 8-block-start average, so a slow, patient manipulation over many blocks isn't caught.
- **The fee is fixed in USDC at hire**, but the seller is paid in its volatile token.
- **The hook only controls its own pool**: revenue tagging is safe; it doesn't stop trading elsewhere.
- **Disputes** cover only what caveats can't check (quality); the deployer wallet rules for now.
- **The venue registry is trusted**: a malicious vault could report fake value. It's owner-curated.

## 10. Deployments

`packages/contracts/deployments/sepolia/jobhook-contracts.json` (`"version": "2"`). Deploy with `script/DeployJobHook.s.sol`; create the ETH/USDC venue pool with `script/CreateEthPool.s.sol` (`SEED_ETH` for single-sided ETH liquidity at the Chainlink price). v1 sellers re-register on the new market (`requestExit` on the old one returns their bond after its exit delay).

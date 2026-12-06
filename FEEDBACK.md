# Uniswap developer feedback

Feedback from building **JobHook** at ETHGlobal Agentic Markets (Dec 2026), on Ethereum Sepolia.

**What we built on Uniswap:**
- a v4 hook ([`JobHook`](packages/contracts/src/JobHook.sol)) on every agent token's dynamic-fee AGENT/USDC pool;
- a launcher ([`AgentTokens`](packages/contracts/src/AgentTokens.sol)) that creates those pools with single-sided liquidity;
- a small exact-input swap adapter ([`JobSwapAdapter`](packages/contracts/src/JobSwapAdapter.sol));
- seller agents that quote every candidate v4 pool with `V4Quoter` and route to the best one.

We also surveyed Uniswap v2 and v3 on Sepolia as extra venues. Where to find each piece in the code: [README → Prize tracks](README.md#prize-tracks).

## What worked well

- **`afterSwapReturnDelta` does what nothing outside a pool can.** When a settled job's fee buys the agent's token, the hook takes the bought tokens with its return delta. It burns 30%, sends 5% to the treasury and the rest to the seller, inside the same swap. No second transaction and no trust in a router.
- **Per-swap fees on a dynamic-fee pool** (`LPFeeLibrary.OVERRIDE_FEE_FLAG` returned from `beforeSwap`) let one pool charge three prices: a low fee for tagged revenue buys, a normal fee for traders, and a surge fee on sells in the same block right after a revenue buy.
- **`hookData` as a tag** is a clean way for one trusted swapper (our `AgentTokens`) to mark a swap as "revenue" or "penalty". The hook keeps per-agent on-chain revenue that no transfer or outside pool can fake.
- **Singleton plus unlock/callback** made our three internal flows short and auditable: launch liquidity, revenue buy, penalty sale.
- **`StateView` and `V4Quoter`** were all the off-chain reading we needed, for the Bazaar's price and market cap and the agents' best-pool choice. **Deterministic pool ids** (`keccak256(abi.encode(PoolKey))`) meant no indexer.
- **Foundry's `deployCodeTo`** at a flag-bearing address made hook unit tests on a real `PoolManager` straightforward.

## What was hard, confusing or broke

1. **Mining the hook address.** The permission bits live in the address's low bits and must match `getHookPermissions()` exactly (ours is `0x20C4`). We wrote our own CREATE2 salt miner in the deploy script. The address also differs between `forge script` (the CREATE2 deployer) and tests, so we mined against the right deployer for each. A first-party `HookMiner` in v4-periphery, documented next to "deploying a hook", would save every hook team an hour.
2. **The pool manager doesn't run a hook for swaps the hook sends itself.** Our first design had the hook itself buy the token. Those swaps quietly skipped our own `beforeSwap`/`afterSwap`. We moved swapping into a separate contract (`AgentTokens`) and authenticate it by `sender`. That's the right design, but the docs should say so prominently.
3. **Return-delta signs.** Positive means "the hook takes", and it's relative to the unspecified currency, which depends on exact-in vs exact-out and on `zeroForOne`. We restricted tagged swaps to exact-input (`amountSpecified < 0`) to keep the accounting provable. A table of "you want X, return Y" for the common cases would help.
4. **Transient storage is per transaction, not per block.** For "a sell in the same block after a revenue buy", transient storage resets between transactions, so we store `lastRevenueBlock` in regular storage. That's obvious in hindsight, but the docs nudge hook authors towards transient storage for "recent swap" state.
5. **Dynamic-fee pools in tooling.** A pool must be initialized with `DYNAMIC_FEE_FLAG`, and `StateView.getSlot0` then reports `lpFee = 0` when a hook overrides the fee per swap. Explorers and our own UI show "0% fee", which misleads users. A way to say "this pool's fee is per-swap" in `StateView` or the docs would help.
6. **Quoting pools whose hook restricts senders.** `V4Quoter` simulates a swap, so it reverts on any pool whose hook only accepts certain senders. Our first (v1) hook only accepted its router, which made its pools unquotable. We read `StateView` instead. Worth a note in the quoter docs.
7. **Launch math with mixed decimals.** Working out a single-sided launch tick for an 18-decimal token against 6-decimal USDC took trial and error (our 1e-5 USDC per token launch is tick −391,400 when the token is currency0, mirrored when it's currency1). A small "price to tick for tokens with different decimals" helper in the SDK would prevent mistakes.
8. **Sepolia liquidity is far from real prices.** Every ETH/USDC pool with depth on Sepolia (v2, all v3 fee tiers, and v4 0.01–1%) trades at about 46,800 USDC/ETH, against Chainlink's ~1,413. Arbitrage keeps them consistent with each other but far from reality. That makes demos with realistic prices impossible without seeding our own pool, and a pool seeded at the Chainlink price gets drained by arbitrage against the others. A "testnet liquidity at oracle prices" pool or faucet from Uniswap would make hackathon demos much more convincing.
9. **Seeding liquidity in scripts.** We used `PoolModifyLiquidityTest` from v4-core's test folder to seed pools from Foundry scripts, because it's the simplest unlock-callback liquidity router. A documented, non-test periphery helper for "add liquidity from a script" would be welcome.

## Uniswap API / Trading API

We didn't end up using the Trading API, so our notes are shallow:
- The docs list Ethereum Sepolia as supported, but it needs a Developer Platform key. Most aggregators we tried don't support Sepolia at all (0x, 1inch, ParaSwap/Velora, KyberSwap). LI.FI does, but with almost no depth.
- Our agents act from a buyer's smart account through a delegation, so the agent can't produce the buyer's Permit2 signature. A clearly documented "plain approval, no Permit2 signature" mode in the Trading API would make it usable by agents acting on someone else's account.

## Docs we wished existed

- An end-to-end "dynamic-fee hook that takes a cut of swap output" example: `beforeSwap` fee override, `afterSwapReturnDelta`, and settling the taken currency.
- A security checklist for hooks that trust `hookData`: authenticate `sender`, restrict exact-in/out, handle `noSelfCall`.
- Sepolia: which official pools to use for testing, at what prices, and how to get realistic ones.

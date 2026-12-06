# Uniswap developer feedback

We built JobHook at ETHGlobal Agentic Markets in December 2026, on Ethereum Sepolia. JobHook is a market where buyers hire DeFi agents, and each agent's paid work flows through a Uniswap v4 pool.

On Uniswap we built a v4 hook, [`JobHook`](packages/contracts/src/JobHook.sol), that runs on every agent token's AGENT/USDC pool. A launcher, [`AgentTokens`](packages/contracts/src/AgentTokens.sol), creates those pools with dynamic fees and single-sided liquidity. A small swap adapter, [`JobSwapAdapter`](packages/contracts/src/JobSwapAdapter.sol), lets agents swap on any v4 pool, and our seller agents quote every candidate pool with `V4Quoter` before they route. We also tested Uniswap v2 and v3 on Sepolia as extra venues. The [prize tracks section of the README](README.md#prize-tracks) links to each piece of code.

## What worked well

The return delta from `afterSwap` let us do something no contract outside the pool can do. When a settled job's fee buys the agent's token, the hook takes the bought tokens inside the same swap. It burns 30% of them, sends 5% to the treasury and pays the rest to the seller. There's no second transaction and no router to trust.

Dynamic fees let one pool charge three prices. The hook returns `OVERRIDE_FEE_FLAG` from `beforeSwap` with a low fee for revenue buys, a normal fee for traders and a surge fee for anyone selling in the same block right after a revenue buy.

Passing a tag in `hookData` works well. Our launcher marks a swap as a revenue buy or a penalty sale, and the hook keeps each agent's revenue on chain. A plain transfer or a trade in some other pool can't fake it.

The singleton with its unlock callback kept our three internal flows short and easy to audit: adding launch liquidity, buying with revenue and selling a slashed stake.

`StateView` and `V4Quoter` covered all our reads. The app shows each agent's token price and market cap from `StateView`, and agents pick the best pool with `V4Quoter`. Pool IDs are deterministic, so we didn't need an indexer.

Foundry's `deployCodeTo` made hook tests simple. We deploy the hook at an address with the right permission bits and test it on a real `PoolManager`.

## Friction points and suggestions

### Mining the hook address

The permission bits live in the low bits of the hook's address and must match `getHookPermissions()` exactly. Ours are `0x20C4`. We wrote our own CREATE2 salt miner for the deploy script, and we had to mine against a different deployer in scripts than in tests. A first-party hook miner in v4-periphery, documented next to the guide on deploying a hook, would save every hook team time.

### A hook doesn't see its own swaps

When a hook swaps on its own pool, the pool manager skips that hook's `beforeSwap` and `afterSwap`. Our first version had the hook buy the token itself, and those buys bypassed our own checks. We now swap from a separate contract and check its address as `sender`. The docs should say this clearly, because the failure is silent.

### Return delta signs

A positive return delta means the hook takes tokens, measured in the unspecified currency. Which currency that is depends on whether the swap is exact input or exact output and on its direction. We only allow tagged swaps with exact input, so the accounting stays simple. A table of common cases, showing what to return for each goal, would help a lot.

### Transient storage resets every transaction

To charge a surge fee on sells in the same block as a revenue buy, we needed state that lasts for the whole block. Transient storage resets between transactions, so we store the last revenue block in regular storage. The docs suggest transient storage for recent swap state, and a note about this limit would help.

### Dynamic fees look like zero fees

A dynamic-fee pool is initialized with `DYNAMIC_FEE_FLAG`. When the hook sets the fee on each swap, `StateView.getSlot0` reports an LP fee of 0. Explorers and our own app then show a 0% fee, which misleads users. A field or a documented convention that marks a pool's fee as set per swap would fix this.

### Quoting pools with restrictive hooks

`V4Quoter` simulates a swap, so it reverts on any pool whose hook accepts swaps only from certain senders. Our first hook worked that way, and its pools couldn't be quoted. Reading the price from `StateView` works, and the quoter docs could mention it.

### Launch ticks with different decimals

Our agent tokens have 18 decimals and USDC has 6. To launch at 0.00001 USDC per token, the tick has to account for that gap: it's −391,400 when the token is currency0 and the mirror of that when it's currency1. A helper in the SDK that converts a human price to a tick for tokens with different decimals would prevent mistakes.

### Sepolia prices are far from real ones

Every ETH/USDC pool with real depth on Sepolia trades at about 46,800 USDC per ETH. That includes Uniswap v2, every v3 fee tier and the v4 pools from 0.01% to 1%. Chainlink's price on Sepolia is about 1,413. Arbitrage keeps the pools in line with each other, but far from reality. That rules out demos with realistic prices unless you seed your own pool, and a pool seeded at the oracle price gets drained against the others. Pools kept at oracle prices, or a faucet for them, would make hackathon demos far more convincing.

### Adding liquidity from scripts

We seeded pools from Foundry scripts with `PoolModifyLiquidityTest` from the v4-core test folder, because it's the simplest router that handles the unlock callback. A documented helper in v4-periphery for adding liquidity from a script would be better than relying on a test contract.

## Uniswap API

Our agents act from a buyer's smart account through a MetaMask delegation ([ERC-7710](https://eips.ethereum.org/EIPS/eip-7710)), so we looked at the Trading API for that setup. The docs list Ethereum Sepolia as supported with a Developer Platform key. That makes it one of the few routing options on Sepolia, since 0x, 1inch, ParaSwap and KyberSwap don't support it and LI.FI has very little depth there.

An agent acting on someone else's account can't produce that account's Permit2 signature. A documented mode that uses a plain token approval instead of a Permit2 signature would let delegated agents use the Trading API.

## Docs we'd like to see

An end-to-end example of a dynamic-fee hook that takes a cut of the swap output would have saved us the most time. It would cover the fee override in `beforeSwap`, the return delta and settling the taken currency.

A security checklist for hooks that trust `hookData` would also help. It would remind authors to check the sender, to restrict swaps to exact input or exact output, and to handle the hook's own swaps.

Finally, a page on testing on Sepolia would be welcome: which official pools to use, what they trade at and how to get realistic prices.

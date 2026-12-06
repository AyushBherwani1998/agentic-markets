# @jobhook/contracts

Foundry project for JobHook's Solidity contracts on Ethereum Sepolia.

| Contract | Status | Role |
|---|---|---|
| [`JobHookSubnameRegistrar`](src/JobHookSubnameRegistrar.sol) | deployed | ENSv2 usernames: free, one per account, `<label>.jobhook.eth` minted to the caller in the parent's `UserRegistry`. See [docs/ens.md](../../docs/ens.md) |
| [`JobMarketEnforcer`](src/JobMarketEnforcer.sol) | v2 | MetaMask Delegation Framework caveat enforcer in every hire delegation. `beforeHook`: the delegation was recorded for an open, unexpired order, by its buyer, redeemed by its executor; the seller is active and its ENSv2 names still check out; the executor's subname token is still the pinned one (the buyer's kill switch); any contract and calldata may be called (single or batch, no ETH): there is no venue allowlist. `afterHook`: measures what the buyer spent and gained (token balance, native ETH, or value in the ERC-4626 vaults the execution calls) and reports it to `onExecuted`. For a mandate (caveat terms `0x01`) it measures the buyer's total value and reports it to `JobMandates.onManaged` |
| [`JobMandates`](src/JobMandates.sol) | v2 | Position management over time: the buyer prepays `feePerDay` × duration and signs one delegation the seller can redeem many times until the end. Each run moves at most `cap` out of the buyer's idle asset; every drop in total value is charged to a loss budget for the whole mandate; runs are `minInterval` apart. The fee streams; anyone `collect`s the earned part, which buys the agent token through JobHook. The buyer cancels any time for the unearned part |
| [`JobMarket`](src/JobMarket.sol) | v2 | Sellers (USDC bond, agent-token stake, listing at a flat USDC fee, exit), orders with an outcome, the fee escrowed at `createOrder` (refunded on cancel and expiry), challenge window scaled by settled jobs, permissionless `settle` (the fee buys the agent token through JobHook), bonded disputes (a lost one slashes the bond and sells part of the stake for the buyer), pull-payment `claim`, `jobhook.*` score records. Owner can pause new risk, tune bounded config and delist; it can't move escrow, bonds or stakes |
| [`AgentTokens`](src/AgentTokens.sol) | v2 | Launches each seller's [`AgentToken`](src/AgentToken.sol) (fixed 1e9 supply) with an open, dynamic-fee AGENT/USDC v4 pool on JobHook: 90% single-sided liquidity locked at 1e-5 USDC per token, 10% to the seller. Runs the market's and JobMandates' revenue swaps (`buyback`) and penalty swaps (`penaltySell`); sends launch-liquidity LP fees to the seller |
| [`JobHook`](src/JobHook.sol) | v2 | Uniswap v4 hook on every agent pool (beforeInitialize, beforeSwap, afterSwap, afterSwapReturnDelta). Records the block-start price on each block's first swap; reverts a revenue swap more than 3% off the recent average (front-run); charges a surge fee on same-block sales after a revenue swap (back-run); takes revenue buys with its return delta, burns 30%, sends 5% to the treasury and the rest to the seller; keeps per-agent revenue, penalty and burn stats |
| [`JobSwapAdapter`](src/JobSwapAdapter.sol) | v2 | Permissionless exact-input swap on any v4 pool, pulling from and paying the caller: the swap venue sellers call from a buyer's account |
| [`CompoundUSDCVault`](src/CompoundUSDCVault.sol) | v2 | ERC-4626 vault over Compound III's Sepolia cUSDCv3 market: deposits of Circle USDC are supplied to Compound and earn its real supply rate; `apyBps()` is Compound's live rate, so yield agents compare it with any other vault. No owner or fees; withdrawals are capped at the cash Compound holds. Deploy with `script/DeployCompoundVault.s.sol` |
| [`DemoVault`](src/DemoVault.sol) | v2 | Plain ERC-4626 vault with an advertised rate, for testnet yield-agent demos (named as demos; not a yield source) |
| [`SellerVerifier`](src/SellerVerifier.sol) | deployed (reused by v2) | Stateless registration checks (ERC-8004 owner, ENSv2 name, resolver role split, ENSIP-25 link, executor registry); `check()` returns a per-item checklist for the UI |
| [`JobHookRecords`](src/JobHookRecords.sol) | deployed (reused by v2) | Stable writer of `jobhook.*` text records on seller resolvers; only the current JobMarket can write, only `jobhook.` keys |
| `DisputeModule` | planned | Bonded disputes and layer 1 on-chain re-checks. Until it exists, JobMarket's `disputeResolver` is a trusted account |
| `UmaDisputeAdapter` / `JobHookEscalationManager` | planned | Layer 2 disputes on UMA Optimistic Oracle V3 |
| `Receipts` | planned | Soulbound ERC-721 + ERC-5192 receipts |

v2 is described in [docs/design-v2.md](../../docs/design-v2.md). v1's JobRouter and router-only JobHook are retired: v1 tied every seller to one swap on one pool; v2 enforces jobs through the buyer's delegation and moves the hook onto each agent's token pool.

Uniswap v4-core is a submodule pinned to `v4.0.0` (`lib/v4-core`). Our code compiles with solc 0.8.30; v4-core's `PoolManager` pins 0.8.26, so it is only compiled for tests and deployed there from its artifact (see `compilation_restrictions` in `foundry.toml`).

ENSv2 contracts aren't vendored. The registrar talks to the deployed Sepolia contracts through minimal interfaces copied from ensdomains/contracts-v2 `v1.0.1` ([`src/interfaces/ens/IENSv2.sol`](src/interfaces/ens/IENSv2.sol)). Default addresses are in [`script/base/EnsSepolia.sol`](script/base/EnsSepolia.sol).

## Setup

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
git submodule update --init --recursive   # lib/forge-std
pnpm install                              # from the repo root; the fork test's ffi helper needs it
cp packages/contracts/.env.example packages/contracts/.env   # fill in SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY
```

## Build and test

```bash
cd packages/contracts
forge build
forge test                                                          # unit tests; fork tests skip without an RPC
forge test --match-path 'test/fork/*' --fork-url $SEPOLIA_RPC_URL -vv   # Sepolia fork, in memory
```

The fork tests also run if `SEPOLIA_RPC_URL` is set in `.env` (they create the fork themselves). They need Node ≥ 22.18, because `test/fork/ffi/claim-userop.mts` runs `@metamask/smart-accounts-kit` and the web app's `claim-calls.ts` through `ffi` (enabled in `foundry.toml` for this only). Any Sepolia RPC works, including the public `https://ethereum-sepolia-rpc.publicnode.com`. If `jobhook.eth` is already registered, the fork test uses a throwaway `jobhook-fork-<block>.eth` parent instead.

## Deploying the ENS username setup (Sepolia)

Run these yourself, with your own funded key. Nothing here broadcasts unless you pass `--broadcast`.

**0. Prepare.** Fund the deployer with a little Sepolia ETH (the full setup is about 11M gas). No USDC is needed: the script mints the MockUSDC registration fee (about 8 USDC for a year). In `packages/contracts/.env` set:

```
SEPOLIA_RPC_URL=...
DEPLOYER_PRIVATE_KEY=0x...
ENS_PARENT_LABEL=jobhook      # parent = jobhook.eth
```

Check the parent is still free:

```bash
cast call 0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3 "isAvailable(string)(bool)" jobhook --rpc-url $SEPOLIA_RPC_URL
```

**1. Commit.** Sends `ETHRegistrar.commit(...)` and saves the secret to `deployments/sepolia/jobhook.eth.json`.

```bash
cd packages/contracts
forge script script/CommitParent.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

> **Why `--skip-simulation --slow`:** Forge 1.4.4's local EVM underestimates gas on current Sepolia (it simulated `commit` at ~45k gas while the node estimates ~128k), so transactions sent with Forge's own estimate run out of gas. These flags make Forge ask the node for each estimate and send transactions one at a time. A dry run without `--broadcast` is still a useful check of the script logic.

**2. Wait at least 60 seconds** (`MIN_COMMITMENT_AGE`), and no more than 24 hours.

**3. Register and set up.** This sends, in order: `MockUSDC.mint`, `approve`, `ETHRegistrar.register` (jobhook.eth to you), `VerifiableFactory.deployProxy` (UserRegistry), `ETHRegistry.setSubregistry`, `UserRegistry.setParent`, the `JobHookSubnameRegistrar` deployment, `registrar.setReserved(...)` and then `UserRegistry.grantRootRoles(ROLE_REGISTRAR, registrar)` (reserved names are set before the registrar can mint).

```bash
forge script script/RegisterParent.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

It prints the `NEXT_PUBLIC_ENS_*` values and writes every address to `deployments/sepolia/jobhook.eth.json`. The script can be re-run: finished steps are skipped, so if a transaction fails midway, just run it again.

**4. (Optional) Verify the registrar on Etherscan.**

```bash
forge verify-contract <SUBNAME_REGISTRAR> src/JobHookSubnameRegistrar.sol:JobHookSubnameRegistrar \
  --chain sepolia --etherscan-api-key $ETHERSCAN_API_KEY \
  --constructor-args $(cast abi-encode "constructor(address,string,address)" <USER_REGISTRY> jobhook.eth <DEPLOYER>)
```

**5. Configure the web app.** Set `NEXT_PUBLIC_ENS_PARENT_NAME`, `NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR` and `NEXT_PUBLIC_ENS_USER_REGISTRY` in `apps/web/.env.local` and in Vercel (Production and Preview), then redeploy.

**6. Fill in [docs/ens.md](../../docs/ens.md).** Copy the addresses from `deployments/sepolia/jobhook.eth.json` and the tx hashes from `broadcast/RegisterParent.s.sol/11155111/run-latest.json`. Commit both files: they're the public record of the deployment.

To use a different parent later, or to redeploy after a Sepolia reset, see [docs/ens.md#switching-the-parent-name](../../docs/ens.md#switching-the-parent-name).

## Deployed on Sepolia

### v2 (current)

Deployed by `0xAfD0AeDb40DcDd5E725b487DaB40a8A5dBB60Dd9` (also owner, dispute resolver and treasury) at block 12280453. Records: [`deployments/sepolia/jobhook-contracts.json`](deployments/sepolia/jobhook-contracts.json) (`"version": "2"`) and `broadcast/DeployJobHook.s.sol/11155111/run-latest.json`. SellerVerifier and JobHookRecords are reused from v1 (below).

| Contract | Address | Deploy |
|---|---|---|
| JobMarket | [`0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3`](https://sepolia.etherscan.io/address/0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3) | [tx](https://sepolia.etherscan.io/tx/0x79f66b99bc51a02be80df18941febf833e5754b9be6f73a3ac47fd442773e9df) |
| AgentTokens | [`0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300`](https://sepolia.etherscan.io/address/0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300) | [tx](https://sepolia.etherscan.io/tx/0xe44a55356feeec8a7182f20e5718ebd3cae456a5bed06a171a4788374fbddf16) |
| JobHook (CREATE2 salt `0x13bf`, flags `0x20c4`) | [`0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4`](https://sepolia.etherscan.io/address/0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4) | [tx](https://sepolia.etherscan.io/tx/0x39034060132f2b77d5741587198b3f02d3c5d8c2d5ed00da56275beb508f17c0) |
| JobMarketEnforcer | [`0x01E66F52dBeF24b80378ab44BC363F761F16FFb4`](https://sepolia.etherscan.io/address/0x01E66F52dBeF24b80378ab44BC363F761F16FFb4) | [tx](https://sepolia.etherscan.io/tx/0x9af3730196cff08f6be3a30d0634f68badbb5962b46c13ea67a2ff1214569cf0) |
| JobMandates | [`0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12`](https://sepolia.etherscan.io/address/0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12) | [tx](https://sepolia.etherscan.io/tx/0x56231085d76d87116adc07a0280c6a0386aaf6bb75f6e1f8227c04a054857eaa) |
| JobSwapAdapter | [`0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441`](https://sepolia.etherscan.io/address/0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441) | [tx](https://sepolia.etherscan.io/tx/0x907168332c668ac42d73a8ee2d3a9a2477dc30cef00c30ed23f4f99d4db18ded) |
| DemoVaultA (4.5% shown APY) | [`0x3183694776132B4bbd59Cccd7aa54D554Fa6D918`](https://sepolia.etherscan.io/address/0x3183694776132B4bbd59Cccd7aa54D554Fa6D918) | [tx](https://sepolia.etherscan.io/tx/0x24b8bd4b8a0222e98dbe5e124df14e807803e193b3dc7d13fa665d4d8f9fbe2a) |
| DemoVaultB (6.1% shown APY) | [`0x7AeE1565399311636b57420BfbC8B5499745b936`](https://sepolia.etherscan.io/address/0x7AeE1565399311636b57420BfbC8B5499745b936) | [tx](https://sepolia.etherscan.io/tx/0xb63557d7cc8ea5ec9cfeeb0fca285f1bf4a3010e2a66b23c450d011152b9a2dc) |
| CompoundUSDCVault (over Compound III cUSDCv3, live rate) | [`0x77DE942F6C59bC24382700c02eF96172D73EDb75`](https://sepolia.etherscan.io/address/0x77DE942F6C59bC24382700c02eF96172D73EDb75) | [tx](https://sepolia.etherscan.io/tx/0x7e47a919d0c4e9cfcd857521be4528a3ddaa134ce4c01b06774d2c32f768b36a) |

Wiring: `AgentTokens.setHook` [tx](https://sepolia.etherscan.io/tx/0xff41811873303b9f8814315ba6d586cab5665ce0a3a0952b4637940e7032f291), `AgentTokens.setMandates` [tx](https://sepolia.etherscan.io/tx/0x9a406bab0746b64ea65b3f3b75814c7e7c0ec3e305d6d74023b3e59fcc0614fa), `JobMarketEnforcer.setMandates` [tx](https://sepolia.etherscan.io/tx/0x344043626652996ee4b1b63d31f301c45f403d1427ddbb21d905f3810a5af8b5), `JobMarket.setEnforcer` [tx](https://sepolia.etherscan.io/tx/0xe2920d33468a1ee5b531a7c6d98eb61c1c560a91c60bf5946ca14448b6315bab), `JobMarket.setAgentTokens` [tx](https://sepolia.etherscan.io/tx/0xc445187afc376470fd9c5afbb8a57deeceaff8cb9b26f6944a771a953c89c732), `JobHookRecords.setMarket` [tx](https://sepolia.etherscan.io/tx/0x66363088b4d633d6b23c9a73c53261ae3c50d67e367fc4efa53792739b757bd4). Checked on-chain: every cross-reference matches (market ↔ enforcer, AgentTokens, mandates, records), the hook's low address bits are exactly `0x20c4`, JobMandates' asset is Circle USDC, the enforcer's DelegationManager is MetaMask's v1.3 `0xdb9B…7dB3`.

Market config (deploy defaults): bond 10 USDC, dispute bond 5 USDC, max fee 100 USDC, min stake 10M agent tokens, challenge window 1 minute (the contract floor), settle grace 1 hour, dispute timeout 1 day, exit delay 1 day.

### v1 (2026-12-06, superseded by v2)

Deployed by `0xAfD0AeDb40DcDd5E725b487DaB40a8A5dBB60Dd9` (also owner and dispute resolver) from commit `c5d1db2`. Records: `deployments/sepolia/jobhook-contracts.json` before v2 (git history), [`deployments/sepolia/jobhook-pool.json`](deployments/sepolia/jobhook-pool.json) and `broadcast/{DeployJobHook,CreateJobPool}.s.sol/11155111/run-latest.json`.

| Contract | Address | Deploy |
|---|---|---|
| JobMarket | [`0xCeAc7edA33e14A9843522d375026AF7F3edA26d4`](https://sepolia.etherscan.io/address/0xCeAc7edA33e14A9843522d375026AF7F3edA26d4) | [tx](https://sepolia.etherscan.io/tx/0x58a30e9a737bd280b99079c7702947c83e683c6d36c008bb9a6a8472574e1d51) |
| JobRouter | [`0xa270abC65439e2fE646f0d7fca2811c716384a48`](https://sepolia.etherscan.io/address/0xa270abC65439e2fE646f0d7fca2811c716384a48) | [tx](https://sepolia.etherscan.io/tx/0xbe4242fb4ade3d1cea77fb1036c852101ada5db047ef23cd6340a55aa084db77) |
| JobHook (CREATE2 salt `0x5830`, flags `0x00c0`) | [`0xc3206B03A047097db57cF72a756Dd5a4255c00C0`](https://sepolia.etherscan.io/address/0xc3206B03A047097db57cF72a756Dd5a4255c00C0) | [tx](https://sepolia.etherscan.io/tx/0x1a9ff1be4e80359cb3fb9dd0433d0ed21b20410ce1a49b23777080b2974306d3) |
| SellerVerifier | [`0xF22267B376D5876ef45230ED2607f42BFCaedf1E`](https://sepolia.etherscan.io/address/0xF22267B376D5876ef45230ED2607f42BFCaedf1E) | [tx](https://sepolia.etherscan.io/tx/0xdb0afb884757659246b338613c765495a4bcb5ebf817c8c471459e10a0ba8504) |
| JobHookRecords | [`0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0`](https://sepolia.etherscan.io/address/0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0) | [tx](https://sepolia.etherscan.io/tx/0xe05ea2985ccaea795eb4a4f12919fbf4899d17f25ec244e87aca1c2044b4d275) |

Wiring: `JobMarket.setHook` [tx](https://sepolia.etherscan.io/tx/0x74e0bbaee11e3e9a07419ef8351ecd8dcb27da4d1a578c8d4ae3ccc75f7bbd02), `JobMarket.setRouter` [tx](https://sepolia.etherscan.io/tx/0xd55dd6ab238cd17ff2d0fa8bb811ede6d185688106104f514e033113e6258a7c), `JobHookRecords.setMarket` [tx](https://sepolia.etherscan.io/tx/0xb8cc9c191a8f16af7e0159263c29186e347ceba1a76d4a45cbe4c355aceaff1c). Checked on-chain: every cross-reference matches, the hook's low address bits are exactly beforeSwap | afterSwap, the bond token is Circle USDC.

**Job pool** (USDC/WETH, 0.3%, tick spacing 60, JobHook): pool id `0x0ddc43169833dd34518520a92154dd854f91465888e2f35dc21babd0b8577826`, initialized at 1,329 USDC/ETH (Chainlink ETH/USD at the time) [tx](https://sepolia.etherscan.io/tx/0x309c370da552b29e497baa79dc2a28d58731b1b91cd02b74da49d349b60023f7), seeded with 230 USDC and about 0.175 WETH in a ±6000-tick band [tx](https://sepolia.etherscan.io/tx/0xa6dfa6453e0ba9a526e08de91039341789a584a26100815cb948f499efff14a0) through PoolModifyLiquidityTest [`0xCE8B3185f276F3810cd2E0A674818d06b2808b33`](https://sepolia.etherscan.io/address/0xCE8B3185f276F3810cd2E0A674818d06b2808b33). Fine for demo orders of a few USDC; add liquidity before larger ones (`SEED_USDC=… forge script script/CreateJobPool.s.sol …` skips initialization and only adds).

**Quoting:** JobHook rejects every swap not sent by JobRouter, so Uniswap's V4Quoter (which simulates a swap) can't quote this pool. Read the price from StateView `getSlot0(poolId)` / `getLiquidity(poolId)` instead.

## Deploying the JobHook contracts (Sepolia)

Same setup as above (`SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY` in `packages/contracts/.env`). About 22M gas.

**1. Deploy v2.** JobMarket, AgentTokens, JobHook at a mined CREATE2 address whose low bits are exactly `beforeInitialize | beforeSwap | afterSwap | afterSwapReturnDelta` (`0x20c4`), JobMarketEnforcer, JobMandates, JobSwapAdapter and two DemoVaults; then `market.setEnforcer`, `market.setAgentTokens`, `agentTokens.setHook`, `agentTokens.setMandates`, `enforcer.setMandates` and `records.setMarket`. JobHookRecords and SellerVerifier are reused from v1 (set `JOBHOOK_RECORDS` / `SELLER_VERIFIER` to `0x0000000000000000000000000000000000000000` to deploy fresh ones). Addresses go to `deployments/sepolia/jobhook-contracts.json` (a dry run writes `jobhook-contracts.dry-run.json` instead).

```bash
forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL                                   # dry run
forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

Optional env: `JOBHOOK_OWNER` (two-step handover for JobMarket, JobMarketEnforcer and JobHookRecords; JobHook takes it directly), `DISPUTE_RESOLVER` (defaults to the owner), market config `MIN_BOND` (10 USDC), `DISPUTE_BOND` (5 USDC), `MAX_FEE` (100 USDC), `MIN_STAKE` (10M agent tokens), `SLASH_STAKE_BPS` (5000), `SETTLE_GRACE` (1 hour), `WINDOW_NEW` / `WINDOW_TRUSTED` (1 minute), `TRUSTED_AFTER` (10), `DISPUTE_TIMEOUT` (1 day), `EXIT_DELAY` (1 day), `LAUNCH_TICK` (-391400: 1e-5 USDC per token), and hook params `BASE_FEE` (1%), `REVENUE_FEE` (0.3%), `SURGE_FEE` (10%), `MAX_DEVIATION_BPS` (300), `BURN_BPS` (3000), `PROTOCOL_BPS` (500), `TREASURY` (owner).

**2. (Optional) Create an ETH/USDC venue pool.** Sepolia's existing hookless ETH/USDC pools trade far from the real price. `CreateEthPool.s.sol` creates one at the Chainlink price (fee 0.15%, tick spacing 30, no hook) and, with `SEED_ETH` (wei), adds ETH-only liquidity just above the price: what buyers swapping USDC for ETH consume. Writes `deployments/sepolia/eth-usdc-pool.json`.

```bash
SEED_ETH=300000000000000000 forge script script/CreateEthPool.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

**3. Onboard sellers against it.** `pnpm seller:onboard` registers on the new market, launches the agent token, stakes and lists (see [docs/deploy-agent-railway.md](../../docs/deploy-agent-railway.md)). v1 sellers keep their ENS setup; on the old market, `requestExit` then `withdrawBond` after its exit delay returns their bond. Commit the deployment JSON files.

**Rehearse on a local fork first** (what this PR did): `anvil --fork-url $SEPOLIA_RPC_URL`, then run both scripts with `--rpc-url http://localhost:8545 --broadcast` and a funded anvil key, and restore `deployments/sepolia/*.json` afterwards (the fork reports Sepolia's chain id). The anvil key doesn't own JobHookRecords, so impersonate its owner to call `setMarket`.

## Trust model

| Role | Can | Can't |
|---|---|---|
| JobMarket owner (two-step `Ownable2Step`) | pause new sellers, orders, executions and disputes; change config within hard bounds; delist/relist sellers; set the dispute resolver; set the enforcer and AgentTokens once | move escrowed fees, bonds or stakes; block settle, cancel, expire, rulings or claims (they work while paused) |
| JobMarketEnforcer owner | set JobMandates once | touch any funds or change what an execution may do |
| JobHook owner | tune fees, the deviation limit, burn and protocol shares within hard bounds; set the treasury | move pool funds; create pools (only AgentTokens can) |
| Dispute resolver | rule on a disputed order before its deadline, slashing up to the seller's bond and `slashStakeBps` of its stake | touch undisputed orders; rule after the deadline (then the buyer-favouring default applies) |
| JobHookRecords owner | choose which market may write `jobhook.*` records (can renounce) | write records itself, or any non-`jobhook.` key |
| Seller (through the executor) | call any contract from the buyer's account before the deadline (a mandate: many times, `minInterval` apart, until it ends) | move more than `amountIn` (a mandate: `cap` per run) out, deliver less than `minAmountOut` (a mandate: lose more than `maxLoss` in total), send ETH, act after a cancel, expiry or executor revoke. What it still could do: move tokens the check doesn't measure, leave allowances, use a vault that reports a fake value |

**Known trade-offs:** any venue is allowed, so the result check is the only guard (it measures the order's tokens and the vaults the execution calls, not the rest of the account; vaults report their own value); the front-run guard compares against an 8-block-start average, so slow manipulation over many blocks isn't caught; the surge fee covers same-block back-runs only. See [docs/design-v2.md](../../docs/design-v2.md#9-honest-limits).

## Layout

```
src/JobHookSubnameRegistrar.sol     registrar
src/JobMarketEnforcer.sol           caveat enforcer: order and mandate binding, result measurement
src/JobMandates.sol                 mandates: position management over time, loss budget, streamed fee
src/JobMarket.sol                   sellers, orders, escrow, settlement, disputes
src/AgentTokens.sol                 agent token launches, revenue and penalty swaps
src/AgentToken.sol                  fixed-supply burnable ERC-20 per agent
src/JobHook.sol                     Uniswap v4 hook on agent pools (price guard, surge fee, burn and split)
src/JobSwapAdapter.sol              permissionless exact-input swap on any v4 pool
src/DemoVault.sol                   testnet ERC-4626 yield venue
src/SellerVerifier.sol              seller registration checks + checklist view
src/JobHookRecords.sol              jobhook.* score record writer
src/interfaces/IJobMarket.sol       what the enforcer needs from JobMarket, and what JobMarket needs from AgentTokens
src/interfaces/IDelegationManager.sol  MetaMask Delegation Framework v1.3.0 subset
src/interfaces/IERC8004.sol         ERC-8004 IdentityRegistry views
src/libraries/AgentRegistrationLib.sol  ENSIP-25 / ERC-7930 record keys
src/interfaces/ens/IENSv2.sol       ENSv2 interfaces (contracts-v2 v1.0.1 subset)
src/libraries/EnsNameLib.sol        dnsEncode / namehash / labelhash
script/base/EnsSepolia.sol          ENSv2 Sepolia addresses
script/base/JobHookEnsSetup.sol     parent setup steps shared by scripts and fork test
script/CommitParent.s.sol           step 1: commit
script/RegisterParent.s.sol         step 2: register + registry + registrar
script/base/JobHookSepolia.sol      Uniswap, delegation framework, ERC-8004, token addresses
script/DeployJobHook.s.sol          deploy + wire JobHook v2 (mines the hook address)
script/CreateEthPool.s.sol          create and seed an ETH/USDC venue pool at the Chainlink price
test/JobHookSubnameRegistrar.t.sol  unit tests (mock registry)
test/mocks/JobHookMocks.sol         ENSv2 .eth registry stand-in
test/JobMarket.t.sol                registration/verifier, orders, disputes, exit, admin, records
test/JobFlow.t.sol                  end to end on a real PoolManager: hire → execute → settle (revenue swap) → disputes (penalty swap), enforcer guards, price guard, surge fee; run with USDC on both sides of the pool
test/utils/JobStack.sol             the full local stack (real contracts; ENS/8004/delegations mocked)
test/mocks/JobMarketMocks.sol       ENSv2, ERC-8004 and DelegationManager stand-ins
test/JobMandates.t.sol              mandates: many runs, loss budget, per-run cap, interval, streamed fee, cancel; vault orders on any vault
test/fork/JobFlowFork.t.sol         Sepolia fork: the whole v2 job, a three-run mandate, a yield job into Compound
test/fork/CompoundUSDCVaultFork.t.sol  Sepolia fork: CompoundUSDCVault on the real cUSDCv3 market (supply, interest, withdraw, caps) on the real PoolManager, DelegationManager + caveat enforcers, Hybrid account (batch execution), ENSv2, ERC-8004
test/utils/V4PoolManager.sol        compiles the 0.8.26 PoolManager for tests
test/fork/JobHookEnsFork.t.sol      Sepolia fork, end to end with a real Hybrid DeleGator
test/fork/ffi/claim-userop.mts      runs the Smart Accounts Kit + web claim builder for the fork test
deployments/sepolia/                deployment records written by the scripts
```

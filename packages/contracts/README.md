# @jobhook/contracts

Foundry project for JobHook's Solidity contracts on Ethereum Sepolia.

| Contract | Status | Role |
|---|---|---|
| [`JobHookSubnameRegistrar`](src/JobHookSubnameRegistrar.sol) | deployed | ENSv2 usernames: free, one per account, `<label>.jobhook.eth` minted to the caller in the parent's `UserRegistry`. See [docs/ens.md](../../docs/ens.md) |
| [`JobHook`](src/JobHook.sol) | deployed | Uniswap v4 hook. `beforeSwap`: router-only, order open and unexpired, pool and exact-input amount match the order, seller active and still owning its ENSv2 name with the registered resolver and executor registry, executor subname token still the pinned one (the buyer's kill switch). `afterSwap`: full fill and limit price from the real swap delta, then `onFill` and `HookSwap` / `HookFee` / `JobFill` events. Reads orders through [`IJobMarket`](src/interfaces/IJobMarket.sol) |
| [`JobMarket`](src/JobMarket.sol) | deployed | Sellers (bond, listing, exit), orders, fee escrow, challenge window scaled by settled jobs, permissionless `settle`, bonded disputes with a resolver role and a buyer-favouring timeout, pull-payment `claim`, `jobhook.*` score records. Owner can pause new risk, tune bounded config and delist; it can't move escrow or bonds |
| [`JobRouter`](src/JobRouter.sol) | deployed | The executor's entry point and JobHook's only swapper: checks the executor, the pool's hook and the buyer's recorded delegation, redeems it through MetaMask's DelegationManager for exactly `amountIn + fee`, escrows the fee, swaps, sends the output to the buyer. Keeps no balance |
| [`SellerVerifier`](src/SellerVerifier.sol) | deployed | Stateless registration checks (ERC-8004 owner, ENSv2 name, resolver role split, ENSIP-25 link, executor registry); `check()` returns a per-item checklist for the UI |
| [`JobHookRecords`](src/JobHookRecords.sol) | deployed | Stable writer of `jobhook.*` text records on seller resolvers; only the current JobMarket can write, only `jobhook.` keys |
| `DisputeModule` | planned | Bonded disputes and layer 1 on-chain re-checks. Until it exists, JobMarket's `disputeResolver` is a trusted account |
| `UmaDisputeAdapter` / `JobHookEscalationManager` | planned | Layer 2 disputes on UMA Optimistic Oracle V3 |
| `Receipts` | planned | Soulbound ERC-721 + ERC-5192 receipts |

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

## Deployed on Sepolia (2026-12-06)

Deployed by `0xAfD0AeDb40DcDd5E725b487DaB40a8A5dBB60Dd9` (also owner and dispute resolver) from commit `c5d1db2`. Records: [`deployments/sepolia/jobhook-contracts.json`](deployments/sepolia/jobhook-contracts.json), [`deployments/sepolia/jobhook-pool.json`](deployments/sepolia/jobhook-pool.json) and `broadcast/{DeployJobHook,CreateJobPool}.s.sol/11155111/run-latest.json`.

| Contract | Address | Deploy |
|---|---|---|
| JobMarket | [`0xCeAc7edA33e14A9843522d375026AF7F3edA26d4`](https://sepolia.etherscan.io/address/0xCeAc7edA33e14A9843522d375026AF7F3edA26d4) | [tx](https://sepolia.etherscan.io/tx/0x58a30e9a737bd280b99079c7702947c83e683c6d36c008bb9a6a8472574e1d51) |
| JobRouter | [`0xa270abC65439e2fE646f0d7fca2811c716384a48`](https://sepolia.etherscan.io/address/0xa270abC65439e2fE646f0d7fca2811c716384a48) | [tx](https://sepolia.etherscan.io/tx/0xbe4242fb4ade3d1cea77fb1036c852101ada5db047ef23cd6340a55aa084db77) |
| JobHook (CREATE2 salt `0x5830`, flags `0x00c0`) | [`0xc3206B03A047097db57cF72a756Dd5a4255c00C0`](https://sepolia.etherscan.io/address/0xc3206B03A047097db57cF72a756Dd5a4255c00C0) | [tx](https://sepolia.etherscan.io/tx/0x1a9ff1be4e80359cb3fb9dd0433d0ed21b20410ce1a49b23777080b2974306d3) |
| SellerVerifier | [`0xF22267B376D5876ef45230ED2607f42BFCaedf1E`](https://sepolia.etherscan.io/address/0xF22267B376D5876ef45230ED2607f42BFCaedf1E) | [tx](https://sepolia.etherscan.io/tx/0xdb0afb884757659246b338613c765495a4bcb5ebf817c8c471459e10a0ba8504) |
| JobHookRecords | [`0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0`](https://sepolia.etherscan.io/address/0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0) | [tx](https://sepolia.etherscan.io/tx/0xe05ea2985ccaea795eb4a4f12919fbf4899d17f25ec244e87aca1c2044b4d275) |

Wiring: `JobMarket.setHook` [tx](https://sepolia.etherscan.io/tx/0x74e0bbaee11e3e9a07419ef8351ecd8dcb27da4d1a578c8d4ae3ccc75f7bbd02), `JobMarket.setRouter` [tx](https://sepolia.etherscan.io/tx/0xd55dd6ab238cd17ff2d0fa8bb811ede6d185688106104f514e033113e6258a7c), `JobHookRecords.setMarket` [tx](https://sepolia.etherscan.io/tx/0xb8cc9c191a8f16af7e0159263c29186e347ceba1a76d4a45cbe4c355aceaff1c). Checked on-chain: every cross-reference matches, the hook's low address bits are exactly beforeSwap | afterSwap, the bond token is Circle USDC.

Market config: bond 10 USDC, dispute bond 5 USDC, max fee 5%, challenge window 1 day (1 hour after 10 settled jobs), dispute timeout 2 days, exit delay 2 days.

**Job pool** (USDC/WETH, 0.3%, tick spacing 60, JobHook): pool id `0x0ddc43169833dd34518520a92154dd854f91465888e2f35dc21babd0b8577826`, initialized at 1,329 USDC/ETH (Chainlink ETH/USD at the time) [tx](https://sepolia.etherscan.io/tx/0x309c370da552b29e497baa79dc2a28d58731b1b91cd02b74da49d349b60023f7), seeded with 230 USDC and about 0.175 WETH in a ±6000-tick band [tx](https://sepolia.etherscan.io/tx/0xa6dfa6453e0ba9a526e08de91039341789a584a26100815cb948f499efff14a0) through PoolModifyLiquidityTest [`0xCE8B3185f276F3810cd2E0A674818d06b2808b33`](https://sepolia.etherscan.io/address/0xCE8B3185f276F3810cd2E0A674818d06b2808b33). Fine for demo orders of a few USDC; add liquidity before larger ones (`SEED_USDC=… forge script script/CreateJobPool.s.sol …` skips initialization and only adds).

**Quoting:** JobHook rejects every swap not sent by JobRouter, so Uniswap's V4Quoter (which simulates a swap) can't quote this pool. Read the price from StateView `getSlot0(poolId)` / `getLiquidity(poolId)` instead.

## Deploying the JobHook contracts (Sepolia)

Same setup as above (`SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY` in `packages/contracts/.env`). About 13M gas.

**1. Deploy.** JobHookRecords, SellerVerifier, JobMarket, JobRouter, then JobHook at a mined CREATE2 address whose low bits are exactly `beforeSwap | afterSwap`; then `market.setHook`, `market.setRouter` and `records.setMarket`. Addresses go to `deployments/sepolia/jobhook-contracts.json` (a dry run writes `jobhook-contracts.dry-run.json` instead).

```bash
forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL                                   # dry run
forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

Optional env: `JOBHOOK_OWNER` (two-step handover: the new owner calls `acceptOwnership` on JobMarket and JobHookRecords), `DISPUTE_RESOLVER` (defaults to the owner), and the market config `MIN_BOND` (10 USDC), `DISPUTE_BOND` (5 USDC), `MAX_FEE_BPS` (500), `WINDOW_NEW` (1 day), `WINDOW_TRUSTED` (1 hour), `TRUSTED_AFTER` (10 settled jobs), `DISPUTE_TIMEOUT` (2 days), `EXIT_DELAY` (2 days).

**2. Create the job pool.** USDC/WETH, 0.3%, tick spacing 60, with JobHook, at the Chainlink ETH/USD price (or `POOL_ETH_PRICE`). `SEED_USDC` (base units) adds liquidity in a ±`POOL_RANGE_TICKS` band (default 6000) and wraps the ETH it pairs with; the deployer needs that much Circle USDC ([faucet](https://faucet.circle.com/)). Writes `deployments/sepolia/jobhook-pool.json`.

```bash
SEED_USDC=20000000000 forge script script/CreateJobPool.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
```

**3. Onboard sellers against it.** `JOBHOOK_RECORDS_ADDRESS` and `JOB_MARKET_ADDRESS` for `pnpm seller:onboard` (the main resolver must grant JobHookRecords the text role, so a seller onboarded with `--dev` needs `--version 1`). Commit the deployment JSON files.

**Rehearse on a local fork first** (what this PR did): `anvil --fork-url $SEPOLIA_RPC_URL`, then run both scripts with `--rpc-url http://localhost:8545 --broadcast` and a funded anvil key, and delete the `deployments/sepolia/jobhook-*.json` files it writes (the fork reports Sepolia's chain id).

## Trust model

| Role | Can | Can't |
|---|---|---|
| JobMarket owner (two-step `Ownable2Step`) | pause new sellers, orders, fills and disputes; change config within hard bounds; delist/relist sellers; set the dispute resolver; set hook and router once | move escrowed fees or bonds; block settle, cancel, expire, rulings or claims (they work while paused) |
| Dispute resolver | rule on a disputed order before its deadline, slashing up to the seller's bond | touch undisputed orders; rule after the deadline (then the buyer-favouring default applies) |
| JobHookRecords owner | choose which market may write `jobhook.*` records (can renounce) | write records itself, or any non-`jobhook.` key |
| Executor | call `JobRouter.fill` for its own orders | redirect funds: amounts come from the order, output goes to the buyer |

**Known trade-off:** anyone can create a pool that uses JobHook, and the executor chooses the pool it fills through. The buyer's limit price is enforced whatever the pool; in-limit manipulation (e.g. a self-sandwich) is what disputes are for (docs/design.md 5.4). A pool allowlist in JobMarket would remove the choice if needed.

## Layout

```
src/JobHookSubnameRegistrar.sol     registrar
src/JobHook.sol                     Uniswap v4 hook (beforeSwap / afterSwap checks)
src/JobMarket.sol                   sellers, orders, escrow, settlement, disputes
src/JobRouter.sol                   executor entry point: delegation → fee escrow → swap
src/SellerVerifier.sol              seller registration checks + checklist view
src/JobHookRecords.sol              jobhook.* score record writer
src/interfaces/IJobMarket.sol       what JobHook and JobRouter need from JobMarket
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
script/DeployJobHook.s.sol          deploy + wire the JobHook contracts (mines the hook address)
script/CreateJobPool.s.sol          create and seed the USDC/WETH job pool
test/JobHookSubnameRegistrar.t.sol  unit tests (mock registry)
test/JobHook.t.sol                  hook against a real v4 PoolManager, JobMarket and ENS mocked
test/mocks/JobHookMocks.sol         mock JobMarket, ENS registries and a test router
test/JobMarket.t.sol                registration/verifier, orders, disputes, exit, admin, records
test/JobFlow.t.sol                  end to end on a real PoolManager: fill → settle → claim, router guards
test/utils/JobStack.sol             the full local stack (real contracts; ENS/8004/delegations mocked)
test/mocks/JobMarketMocks.sol       ENSv2, ERC-8004 and DelegationManager stand-ins
test/fork/JobFlowFork.t.sol         Sepolia fork: the whole job on the real PoolManager, DelegationManager + enforcers, Hybrid account, ENSv2, ERC-8004
test/utils/V4PoolManager.sol        compiles the 0.8.26 PoolManager for tests
test/fork/JobHookEnsFork.t.sol      Sepolia fork, end to end with a real Hybrid DeleGator
test/fork/ffi/claim-userop.mts      runs the Smart Accounts Kit + web claim builder for the fork test
deployments/sepolia/                deployment records written by the scripts
```

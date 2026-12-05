# @jobhook/contracts

Foundry project for JobHook's Solidity contracts on Ethereum Sepolia.

| Contract | Status | Role |
|---|---|---|
| [`JobHookSubnameRegistrar`](src/JobHookSubnameRegistrar.sol) | ready | ENSv2 usernames: free, one per account, `<label>.jobhook.eth` minted to the caller in the parent's `UserRegistry`. See [docs/ens.md](../../docs/ens.md) |
| [`JobHook`](src/JobHook.sol) | ready (not deployed) | Uniswap v4 hook. `beforeSwap`: router-only, order open and unexpired, pool and exact-input amount match the order, seller active and still owning its ENSv2 name with the registered resolver and executor registry, executor subname token still the pinned one (the buyer's kill switch). `afterSwap`: full fill and limit price from the real swap delta, then `onFill` and `HookSwap` / `HookFee` / `JobFill` events. Reads orders through [`IJobMarket`](src/interfaces/IJobMarket.sol) |
| `JobRouter` | planned | Executor entry point; redeems ERC-7710 delegations and swaps through the PoolManager |
| `JobMarket` | planned | Listings, seller bonds, fee escrow, settlement, ERC-8004 feedback writer |
| `DisputeModule` | planned | Bonded disputes and layer 1 on-chain re-checks |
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

## Layout

```
src/JobHookSubnameRegistrar.sol     registrar
src/JobHook.sol                     Uniswap v4 hook (beforeSwap / afterSwap checks)
src/interfaces/IJobMarket.sol       what JobHook and JobRouter need from JobMarket
src/interfaces/ens/IENSv2.sol       ENSv2 interfaces (contracts-v2 v1.0.1 subset)
src/libraries/EnsNameLib.sol        dnsEncode / namehash / labelhash
script/base/EnsSepolia.sol          ENSv2 Sepolia addresses
script/base/JobHookEnsSetup.sol     parent setup steps shared by scripts and fork test
script/CommitParent.s.sol           step 1: commit
script/RegisterParent.s.sol         step 2: register + registry + registrar
test/JobHookSubnameRegistrar.t.sol  unit tests (mock registry)
test/JobHook.t.sol                  hook against a real v4 PoolManager, JobMarket and ENS mocked
test/mocks/JobHookMocks.sol         mock JobMarket, ENS registries and a test router
test/utils/V4PoolManager.sol        compiles the 0.8.26 PoolManager for tests
test/fork/JobHookEnsFork.t.sol      Sepolia fork, end to end with a real Hybrid DeleGator
test/fork/ffi/claim-userop.mts      runs the Smart Accounts Kit + web claim builder for the fork test
deployments/sepolia/                deployment records written by the scripts
```

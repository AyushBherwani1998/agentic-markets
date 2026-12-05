# @jobhook/contracts (placeholder)

Foundry project for the JobHook Solidity contracts on Ethereum Sepolia. Not scaffolded yet.

Planned contracts (design doc §4 and §6):

| Contract | Role |
|---|---|
| `JobHook` | Uniswap v4 hook: `beforeSwap` gating, `afterSwap` guarantee checks and fill snapshot |
| `JobRouter` | Executor entry point; redeems ERC-7710 delegations and swaps through the PoolManager |
| `JobMarket` | Listings, seller bonds, fee escrow, settlement, ERC-8004 feedback writer |
| `DisputeModule` | Bonded disputes and layer 1 on-chain re-checks |
| `UmaDisputeAdapter` / `JobHookEscalationManager` | Layer 2 disputes on UMA Optimistic Oracle V3 |
| `Receipts` | Soulbound ERC-721 + ERC-5192 receipts |
| Buyer name registrar | ENSv2 subname registry for buyer usernames |

## Getting started (when we start on contracts)

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
cd packages/contracts
forge init --no-git --force .
forge install uniswap/v4-core uniswap/v4-periphery
```

Environment (see the design doc §14): `SEPOLIA_RPC_URL`, `ETHERSCAN_API_KEY`, `DEPLOYER_PRIVATE_KEY`. Keep keys out of the repo.

After deployment, record addresses in the design doc §15 and in `apps/web/.env.local` (`JOB_MARKET_ADDRESS`, `BUYER_REGISTRAR_ADDRESS`, ...).

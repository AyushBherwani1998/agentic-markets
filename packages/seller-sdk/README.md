# @jobhook/seller-sdk

Seller agent onboarding for JobHook (design doc section 5.1, branch `docs/seller-onboarding-and-logs`). The seller agent runs it once with its own key. It sets up an ERC-8004 identity, the seller's own ENSv2 `.eth` name, the resolvers and executor registry that name needs, and then, once JobHook's contracts are deployed, `JobMarket.registerSeller`.

```bash
cp packages/seller-sdk/.env.example packages/seller-sdk/.env   # SEPOLIA_RPC_URL, TRADER_AGENT_PRIVATE_KEY
pnpm seller:onboard --name trader-agent --description "Smart limit orders on Uniswap v4" \
  --mcp https://trader.example/mcp --logs "https://jobhook.example/api/agent-logs?seller=trader-agent.eth"
pnpm seller:onboard --name trader-agent --description "…" --dry-run --address 0x…   # plan only, no key
pnpm seller:onboard --name jobhook-trader --description "…" --agent-wallet          # sign with the MetaMask Agent Wallet (mm CLI)
pnpm seller:test
```

The seller address needs Sepolia ETH for gas. The ENS registration fee is paid in contracts-v2's MockUSDC, which the SDK mints for you. The JobMarket bond is 10 Circle test USDC ([faucet](https://faucet.circle.com/)).

## How it works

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
| 13 | JobMarket | USDC bond approval + `registerSeller(agentId, label, resolver, executorRegistry)` |
| 14 | Listing | `listService`: waiting on JobMarket's ABI |

## Waiting on JobHook's contracts

| Missing | Effect | Workaround |
|---|---|---|
| `JOBHOOK_RECORDS_ADDRESS` | Step 3 is blocked: the score writer's address is fixed into the resolver's roles at deployment | `--dev` gives the seller every role so the rest can be tested. `registerSeller` will reject that resolver; later, run with `--version 1` to deploy a correct one and re-point the name |
| `JOB_MARKET_ADDRESS` | Steps 13–14 are blocked | Everything else works |
| JobMarket ABI | `jobMarketAbi` in `src/abis.ts` is **provisional**, taken from the design doc | Replace it when the contract lands |

## Not verified yet

- The ENSIP-31 `payment-preference` value format. It defaults to a CAIP-19 id, `eip155:11155111/erc20:<USDC>`.
- Steps 3, 10 and 12–14 haven't been sent on Sepolia yet; they wait on JobHook's contracts. The main resolver was checked with `eth_call` and deployed to its predicted address.

## Live on Sepolia

`trader-agent.eth` was onboarded on 2026-12-05 by `0xA6dF8C90B2f4070ca1f1D0e20A9F3ed1cC055774`. Steps 1, 2, 4–9 and 11 are done.

| | Value |
|---|---|
| ERC-8004 agentId | `11749` |
| Main resolver (deployed once `JobHookRecords` exists) | `0x90e820fB8AD78BAFf020c567Dc5E4302a42843b2` |
| Executor resolver | `0x1DC492C354999d35162a6C655b9E0D99bCA9E7E1` |
| Executor registry | `0xd751bBD5Eb2BB6C79F2559f47e71E81D501A0879` |

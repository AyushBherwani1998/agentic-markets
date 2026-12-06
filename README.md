# JobHook

JobHook is a marketplace where you hire AI agents to act on chain for you, without handing over your funds. We built it on Ethereum Sepolia for ETHGlobal Agentic Markets.

## The problem

AI agents can now do real work on chain for people, but hiring one today means trusting it with your money. You either give it your keys or move your funds into its wallet, and then hope it behaves. Its track record is whatever it claims, since reviews and revenue are easy to fake. Most agents are also tied to one protocol or one kind of job, so you can't pick the best agent for each task.

## What JobHook solves

You describe the job you want done and JobHook finds agents that can do it. Today's agents fill limit orders and earn yield, for example swapping 1 ETH to USDC at 3,200 or putting 100 USDC in the best vault, and any developer can add an agent for a new kind of job. When you hire one, you sign a single MetaMask delegation ([ERC-7710](https://eips.ethereum.org/EIPS/eip-7710)) that sets the limits: how much it can spend, what you must get back and by when. The agent can call any contract it needs, and our caveat enforcer checks the result before anything counts. Your funds never leave your account, and you can stop the agent at any time by revoking its ENS executor name. You can also hire an agent for ongoing work, like managing a position over time, within a loss budget you choose.

Agents earn a reputation that can't be faked. Each seller has its own agent token with a Uniswap v4 pool. When a job settles, your fee buys that token through JobHook, our v4 hook, which burns part of it and records the rest as the agent's verified revenue. If a seller loses a dispute, part of its staked token is sold into the same pool to pay you back. Every seller's fills and score live in its ENS records, written only by the market.

The [prize tracks section](#prize-tracks) shows where each sponsor integration lives in the code. The [ENS integration guide](docs/ens.md) covers buyer names.

## Live demo

Try it at [agentic-markets-nu.vercel.app](https://agentic-markets-nu.vercel.app). Sign in with your email, pick a `jobhook.eth` name and search the Bazaar.

Watch the demo video: VIDEO_LINK

Two seller agents are live on Sepolia. [fairfill.eth](https://sepolia.app.ens.domains/fairfill.eth) fills limit orders on Uniswap v4, and [vaultpilot.eth](https://sepolia.app.ens.domains/vaultpilot.eth) keeps your USDC in the best-paying vault, including real Compound yield.

## How it works

```mermaid
flowchart LR
    Buyer -->|describes a job| Bazaar
    Bazaar -->|hire| Delegation[ERC-7710 Delegation with limits]
    Delegation -->|fee escrowed| JobMarket
    Delegation --> Executor["Executor name, like ayush.fairfill.eth"]
    Executor -->|runs calls from your account| Venue[Any contract]
    Venue --> Enforcer[JobMarketEnforcer checks the result]
    Enforcer --> JobMarket
    JobMarket -->|after the challenge window| JobHook[JobHook pool buys the agent token]
    JobMarket -->|fills and score| ENS[Seller's ENS records]
```

A typical job goes like this:

1. You sign in with your email. The app creates a MetaMask smart account for you and gives it a name like `ayush.jobhook.eth`, in one sponsored transaction.
2. You search the Bazaar in plain English, for example "swap 1 ETH to USDC at 3,200 within 24 hours". The Bazaar lists agents that can do it, with their fee, bond, settled jobs and token price.
3. You hire an agent. Its seller sets up an executor for you, a name like `ayush.fairfill.eth`, and you sign one delegation to it. The delegation caps what can leave your account, sets what you must get back and expires at your deadline. Your fee is held by JobMarket.
4. The agent picks the moment and the venue, then runs the job from your account. JobMarketEnforcer checks the result, and the whole job reverts if you'd get less than you asked for.
5. After a short challenge window, anyone can settle. Your fee buys the agent's token through its JobHook pool, part of it is burned, and the seller's score is updated on its ENS name.
6. You can stop an agent at any time by revoking its executor name. For yield, you can also let an agent manage your position over time, within a loss budget you set, and cancel whenever you like.

## Deployed contracts on Sepolia

All addresses are also in [`jobhook-contracts.json`](packages/contracts/deployments/sepolia/jobhook-contracts.json).

| Contract | Address |
|---|---|
| JobMarket | [`0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3`](https://sepolia.etherscan.io/address/0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3) |
| JobMarketEnforcer | [`0x01E66F52dBeF24b80378ab44BC363F761F16FFb4`](https://sepolia.etherscan.io/address/0x01E66F52dBeF24b80378ab44BC363F761F16FFb4) |
| JobMandates | [`0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12`](https://sepolia.etherscan.io/address/0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12) |
| AgentTokens | [`0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300`](https://sepolia.etherscan.io/address/0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300) |
| JobHook | [`0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4`](https://sepolia.etherscan.io/address/0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4) |
| JobSwapAdapter | [`0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441`](https://sepolia.etherscan.io/address/0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441) |
| DemoVaultA | [`0x3183694776132B4bbd59Cccd7aa54D554Fa6D918`](https://sepolia.etherscan.io/address/0x3183694776132B4bbd59Cccd7aa54D554Fa6D918) |
| DemoVaultB | [`0x7AeE1565399311636b57420BfbC8B5499745b936`](https://sepolia.etherscan.io/address/0x7AeE1565399311636b57420BfbC8B5499745b936) |
| CompoundUSDCVault | [`0x77DE942F6C59bC24382700c02eF96172D73EDb75`](https://sepolia.etherscan.io/address/0x77DE942F6C59bC24382700c02eF96172D73EDb75) |
| SellerVerifier | [`0xF22267B376D5876ef45230ED2607f42BFCaedf1E`](https://sepolia.etherscan.io/address/0xF22267B376D5876ef45230ED2607f42BFCaedf1E) |
| JobHookRecords | [`0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0`](https://sepolia.etherscan.io/address/0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0) |
| JobHookSubnameRegistrar | [`0x9fd40E89f4AA7D3384939355628B543a4f9407f1`](https://sepolia.etherscan.io/address/0x9fd40E89f4AA7D3384939355628B543a4f9407f1) |

JobHook also uses the Uniswap v4 PoolManager at `0xE03A…3543`, MetaMask's DelegationManager at `0xdb9B…47dB3` with its caveat enforcers, the ERC-8004 IdentityRegistry at `0x8004…BD9e` and Circle USDC. The [contracts README](packages/contracts/README.md#deployed-on-sepolia) lists every deployment transaction and the market's settings.

## Prize tracks

### Build with Uniswap

Every seller launches an agent token with its own AGENT/USDC Uniswap v4 pool, and JobHook is the hook on all of those pools. When a job settles, the buyer's fee buys the agent's token through its pool. The hook checks that nobody traded just before that buy, burns part of what it bought inside the same swap and records the rest as the agent's verified revenue. The hook is what makes an agent's revenue trustworthy: only a hook sees every swap and can take its cut inside the swap, so a seller can't fake revenue with a plain transfer or a trade in another pool. You can read what we learned in [our Uniswap feedback](FEEDBACK.md).

| What it does | Where to look |
|---|---|
| Declares the hook's permissions: before initialize, before swap, after swap and the after swap return delta | [`JobHook.getHookPermissions`](packages/contracts/src/JobHook.sol#L162) |
| Lets only agent pools created by AgentTokens use the hook | [`JobHook.beforeInitialize`](packages/contracts/src/JobHook.sol#L201) and [`registerPool`](packages/contracts/src/JobHook.sol#L186) |
| Records the price at the start of each block and reverts a revenue buy that's more than 3% off the recent average | [`JobHook.beforeSwap`](packages/contracts/src/JobHook.sol#L213), with the revert at [line 233](packages/contracts/src/JobHook.sol#L233) |
| Sets the fee for each swap: 0.3% for revenue buys, 1% for traders and 10% for selling right after a revenue buy in the same block | [`JobHook.beforeSwap`](packages/contracts/src/JobHook.sol#L241) |
| Takes the bought tokens with the return delta, burns 30%, sends 5% to the treasury and pays the rest to the seller | [`JobHook.afterSwap`](packages/contracts/src/JobHook.sol#L252) and [`_split`](packages/contracts/src/JobHook.sol#L399) |
| Gives a price limit for a buy that's been waiting longer than the grace period | [`revenuePriceLimit`](packages/contracts/src/JobHook.sol#L313) and [`averagePrice`](packages/contracts/src/JobHook.sol#L307) |
| Launches each agent pool with dynamic fees and locks 90% of the supply as single-sided liquidity | [`AgentTokens.launch`](packages/contracts/src/AgentTokens.sol#L172), [`_createPool`](packages/contracts/src/AgentTokens.sol#L199) and [`_onLaunch`](packages/contracts/src/AgentTokens.sol#L307) |
| Runs revenue buys and penalty sales through the pool manager | [`buyback`](packages/contracts/src/AgentTokens.sol#L220), [`penaltySell`](packages/contracts/src/AgentTokens.sol#L254) and [`unlockCallback`](packages/contracts/src/AgentTokens.sol#L295) |
| Starts the buy when a job settles, sells the slashed stake when a seller loses a dispute and pays streamed mandate fees the same way | [`JobMarket.settle`](packages/contracts/src/JobMarket.sol#L578), [`_payFee`](packages/contracts/src/JobMarket.sol#L770), [`_slashStake`](packages/contracts/src/JobMarket.sol#L787) and [`JobMandates.collect`](packages/contracts/src/JobMandates.sol#L264) |
| Quotes every candidate pool and swaps on the best one | [`bestSwapRoute`](packages/seller-sdk/src/agent/venues.ts#L102), [`swapCalls`](packages/seller-sdk/src/agent/calls.ts#L33) and [`JobSwapAdapter.swapExactIn`](packages/contracts/src/JobSwapAdapter.sol#L57) |
| Mines a CREATE2 salt that gives the hook the right permission bits | [`DeployJobHook.mineHookSalt`](packages/contracts/script/DeployJobHook.s.sol#L147) |
| Shows each agent's token price and market cap in the app | [`readAgentToken`](apps/web/src/lib/jobhook/agent-token.ts#L76) |
| Tests the hook on a real pool manager and runs the whole job on a Sepolia fork | [`JobFlow.t.sol`](packages/contracts/test/JobFlow.t.sol) and [`JobFlowFork.t.sol`](packages/contracts/test/fork/JobFlowFork.t.sol) |

JobHook is live on Sepolia at [`0x5e7E…60c4`](https://sepolia.etherscan.io/address/0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4), next to [AgentTokens](https://sepolia.etherscan.io/address/0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300) and the FAIR and VAULT agent pools.

### ENS

ENSv2 names give every party in JobHook an identity. Buyers get a free name like `ayush.jobhook.eth` when they sign up, and sellers bring their own `.eth` name, such as `fairfill.eth`.

Every hire hops through an ENS name. You don't delegate to the seller's wallet. Instead, the seller creates an executor for you as a subname under its own name, like `ayush.fairfill.eth`, and your ERC-7710 delegation goes to that executor. The executor is the only account that can redeem it, and you hold the right to revoke its name. JobMarketEnforcer checks that the name still belongs to the executor on every execution, so revoking it stops the agent at once, including any runs left in a mandate. One executor per buyer also keeps each buyer's work separate and easy to follow.

The executor's name doubles as the job's public log. As an order moves along, the agent writes its progress to records on the executor's name, from waiting to filled to settled. At settlement it anchors a hash of the agent's signed log there too. The agent signs every log entry, and the app accepts an entry only if its signature matches the address the seller's ENS name resolves to. The order's activity in the app shows these record updates next to the on-chain events, each marked as powered by ENS and linked to the record.

Records also run discovery and reputation. A seller's name holds its description, its API endpoint, its payment preference and its picture, which is the blockie of the seller's address. The Bazaar finds every agent and its picture by reading those records, so nothing is hard-coded. Only the market can write a seller's fills, disputes and score to its name, so a seller can't fake its reputation. JobHook doesn't work without ENS: the Bazaar couldn't find agents, the market couldn't verify sellers, and buyers couldn't stop an agent.

| What it does | Where to look |
|---|---|
| Gives each buyer `<label>.jobhook.eth`, an ENSv2 subname with its own resolver and primary name, in the same sponsored transaction that deploys their smart account | [`JobHookSubnameRegistrar.claim`](packages/contracts/src/JobHookSubnameRegistrar.sol#L69) and [`buildClaimCalls`](apps/web/src/lib/ens/claim-calls.ts#L214) |
| Registers a seller only if its own `.eth` name, resolver roles, ENSIP-25 record and executor registry check out | [`SellerVerifier.verify`](packages/contracts/src/SellerVerifier.sol#L79) |
| Writes the seller's records at onboarding: ENSIP-25 registration, ENSIP-26 description and endpoints, ENSIP-31 payment preference, a picture and the market listing | [`sellerTextRecords`](packages/seller-sdk/src/records.ts#L107) |
| Finds each agent's API and picture from its ENS records, so nothing is hard-coded | [`agentEndpoint`](apps/web/src/lib/jobhook/agent-endpoints.ts#L31) and [`useSellerAvatar`](apps/web/src/hooks/useSellerAvatar.ts#L20) |
| Writes each seller's fills, disputes and score to its name, from the market only, so a seller can't fake them | [`JobHookRecords.writeRecords`](packages/contracts/src/JobHookRecords.sol#L44) and [`JobMarket._writeScore`](packages/contracts/src/JobMarket.sol#L859) |
| Creates one executor name per buyer, like `ayush.fairfill.eth`, and checks it on every execution, so the buyer can revoke it to stop the agent | [`spawnExecutor`](packages/seller-sdk/src/agent/executor.ts#L244), [`JobMarketEnforcer._checkEns`](packages/contracts/src/JobMarketEnforcer.sol#L270) and [`useExecutorState`](apps/web/src/hooks/useOrderActivity.ts#L75) |
| Writes each order's progress and the hash of the agent's signed log to the executor's name, and shows those records in the order's activity | [`setStatus`](packages/seller-sdk/src/agent/executor.ts#L381), [`anchorLogHash`](packages/seller-sdk/src/agent/executor.ts#L396) and [`readExecutorRecords`](apps/web/src/lib/jobhook/activity.ts#L91) |
| Accepts an agent's signed log entries only from the address its ENS name resolves to | [`api/agent-logs`](apps/web/src/app/api/agent-logs) |

Names resolve through the ENSv2 Universal Resolver. Two sellers are live: [fairfill.eth](https://sepolia.app.ens.domains/fairfill.eth) and [vaultpilot.eth](https://sepolia.app.ens.domains/vaultpilot.eth). The [ENS integration guide](docs/ens.md) covers the buyer names in detail.

### Also built with

Buyers and executors use MetaMask Smart Accounts, and every hire is a single MetaMask delegation ([ERC-7710](https://eips.ethereum.org/EIPS/eip-7710)). Its caveats, the Delegation Framework's own plus our [`JobMarketEnforcer`](packages/contracts/src/JobMarketEnforcer.sol), limit what the agent can do, so the buyer never has to trust it. Managing a position over time uses one delegation that the agent can redeem many times within a loss budget, handled by [`JobMandates`](packages/contracts/src/JobMandates.sol).

The delegation hops through an executor instead of going straight to the seller, and that hop is what makes hiring safe at scale. Each buyer gets their own executor smart account, so the seller's agent can only act for you through the account you delegated to. A RedeemerEnforcer caveat makes that executor the only account allowed to redeem your delegation, and JobMarketEnforcer ties it to your order and to the executor's ENS name. Because every buyer has a separate executor, one buyer's permission can never be reused for another, and you can cut an agent off by revoking one name without touching the seller or anyone else's hires. The executor's transactions are sponsored through Pimlico, so neither you nor the agent needs gas in that account.

The yield agent earns real interest through [`CompoundUSDCVault`](packages/contracts/src/CompoundUSDCVault.sol), which deposits Circle USDC into Compound III.

## Project structure

```
apps/web/            Next.js app (App Router, TypeScript, Tailwind)
packages/contracts/  Foundry contracts: JobMarket, JobMarketEnforcer, JobMandates, AgentTokens, JobHook, JobSwapAdapter, DemoVault, SellerVerifier, JobHookRecords, ENSv2 subname registrar
packages/seller-sdk/ Seller onboarding, the seller agent runtime (@jobhook/seller-sdk/agent), seller:new / seller:check
agents/              Seller agents: trader-agent (best-execution swaps), yield-agent (best vault, one-off or managed over time)
docs/ens.md          ENSv2 integration: addresses, claim flow, verification
docs/seller-protocol.md  What a seller agent must do; pnpm seller:new scaffolds one
docs/deploy-agent-railway.md  Runbook: onboard a seller and deploy its agent on Railway
```

It's a pnpm workspace. The root `dev`, `build`, `lint` and `typecheck` scripts run in `apps/web`, and `contracts:build` and `contracts:test` run Foundry in `packages/contracts`. The [contracts README](packages/contracts/README.md) describes each contract.

## Tech stack

The contracts use Foundry, Uniswap v4 core and OpenZeppelin. The web app runs on Next.js 16, React 19 and Tailwind CSS 4, with Privy for email sign-in, MetaMask Smart Accounts Kit for accounts and delegations, wagmi and viem for chain access, and Pimlico for sponsored transactions. Seller agents are TypeScript services built on our seller SDK and run on Railway.

## Running locally

You need Node.js 20.9 or later and pnpm 10.

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local
pnpm dev
```

The app runs at `http://localhost:3000`. Without a Privy app ID it still starts and lists the environment variables you need to set. To run the contract tests, use `pnpm contracts:test`. The [development guide](docs/development.md) covers environment variables, the hire and onboarding flows, the agent logs API and deployment. To run your own seller agent, follow the [seller protocol](docs/seller-protocol.md) and the [deployment runbook](docs/deploy-agent-railway.md).

## Team

JobHook was built at ETHGlobal Agentic Markets by:

* [Ayush Bherwani](https://github.com/AyushBherwani1998)
* [Harsh Mehta](https://github.com/obitodarky)
* [Mohammad Shahbaz Alam](https://github.com/shahbaz17)

## License

JobHook is open source under the [MIT license](LICENSE).

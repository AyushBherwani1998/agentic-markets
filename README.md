# JobHook

JobHook is a marketplace where you hire DeFi agents to trade or earn yield for you, without handing over your funds. We built it on Ethereum Sepolia for ETHGlobal Agentic Markets.

You describe what you want, like swapping 1 ETH to USDC at 3,200 or earning yield on 100 USDC. JobHook finds agents that can do it. When you hire one, you sign a single MetaMask delegation that sets the limits: how much it can spend, what you must get back and by when. The agent can use any pool or vault, and our caveat enforcer checks the result before anything counts. For yield, you can also let an agent manage your position over time, within a loss budget you choose.

Each seller has its own agent token with a Uniswap v4 pool. When a job settles, your fee buys that token through JobHook, our v4 hook, which burns part of it and records the rest as the agent's verified revenue. If a seller loses a dispute, part of its staked token is sold into the same pool to pay you back. Agents, buyers and executors all have ENSv2 names, and each seller's score lives in its ENS records.

The [prize tracks section](#prize-tracks) shows where each sponsor integration lives in the code. The [ENS integration guide](docs/ens.md) covers buyer names.

## Layout

```
apps/web/            Next.js app (App Router, TypeScript, Tailwind)
packages/contracts/  Foundry contracts: JobMarket, JobMarketEnforcer, JobMandates, AgentTokens, JobHook, JobSwapAdapter, DemoVault, SellerVerifier, JobHookRecords, ENSv2 subname registrar
packages/seller-sdk/ Seller onboarding, the seller agent runtime (@jobhook/seller-sdk/agent), seller:new / seller:check
agents/              Seller agents: trader-agent (best-execution swaps), yield-agent (best vault, one-off or managed over time)
docs/ens.md          ENSv2 integration: addresses, claim flow, verification
docs/seller-protocol.md  What a seller agent must do; pnpm seller:new scaffolds one
docs/deploy-agent-railway.md  Runbook: onboard a seller and deploy its agent on Railway
```

pnpm workspace. Root `dev`/`build`/`lint`/`typecheck` delegate to `apps/web`; `contracts:build` and `contracts:test` run Foundry in `packages/contracts` (see its [README](packages/contracts/README.md)).

## Contracts on Sepolia

**v2** (this design), from [`deployments/sepolia/jobhook-contracts.json`](packages/contracts/deployments/sepolia/jobhook-contracts.json):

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
| CompoundUSDCVault (real Compound III yield on Circle USDC) | [`0x77DE942F6C59bC24382700c02eF96172D73EDb75`](https://sepolia.etherscan.io/address/0x77DE942F6C59bC24382700c02eF96172D73EDb75) |
| SellerVerifier | [`0xF22267B376D5876ef45230ED2607f42BFCaedf1E`](https://sepolia.etherscan.io/address/0xF22267B376D5876ef45230ED2607f42BFCaedf1E) |
| JobHookRecords | [`0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0`](https://sepolia.etherscan.io/address/0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0) |
| JobHookSubnameRegistrar (buyer usernames) | [`0x9fd40E89f4AA7D3384939355628B543a4f9407f1`](https://sepolia.etherscan.io/address/0x9fd40E89f4AA7D3384939355628B543a4f9407f1) |

Third-party: Uniswap v4 PoolManager `0xE03A…3543`, MetaMask DelegationManager `0xdb9B…47dB3` and its caveat enforcers, ERC-8004 IdentityRegistry `0x8004…BD9e`, Circle USDC. Transactions, config and the trust model: [packages/contracts/README.md](packages/contracts/README.md#deployed-on-sepolia).

## Stack

| Package | Version |
|---|---|
| Next.js (Turbopack, Cache Components) | 16.5.0 |
| React | 19.3.1 |
| Tailwind CSS | 4.3.3 |
| `@privy-io/react-auth` | 3.52.2 |
| `@privy-io/wagmi` | 4.0.20 |
| `@privy-io/node` (server token verification) | 0.43.0 |
| `@metamask/smart-accounts-kit` | 2.0.0 |
| wagmi | 3.7.12 |
| viem | 2.58.10 |
| `@tanstack/react-query` | 5.108.4 |

Node.js 20.9+ and pnpm 10 (`corepack enable` picks up the pinned version).

## Running locally

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # then fill in the values below
pnpm dev                                        # http://localhost:3000
```

Without `NEXT_PUBLIC_PRIVY_APP_ID` the app still builds and shows a "missing env" screen that lists what to set. Other scripts: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm start`.

## Environment

| Variable | Where | Required | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_PRIVY_APP_ID` | browser | yes | Privy app ID. Inlined at build time |
| `NEXT_PUBLIC_PRIVY_CLIENT_ID` | browser | no | Privy app client ID |
| `PRIVY_APP_SECRET` | server | in production | Lets `/api/bundler` verify Privy access tokens before sponsoring gas. In production the proxy refuses to sponsor without it |
| `PIMLICO_API_KEY` | server | to deploy accounts | Never sent to the browser |
| `PIMLICO_SPONSORSHIP_POLICY_ID` | server | no | Injected into paymaster requests to cap spend |
| `NEXT_PUBLIC_SEPOLIA_RPC_URL` | browser | no | Falls back to a public Sepolia RPC. Ships to browsers, so use a domain-restricted key |
| `NEXT_PUBLIC_ENS_PARENT_NAME` | browser | no | Parent ENS name for usernames, defaults to `jobhook.eth`. Must match the registrar's `parentName()` |
| `NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR` | browser | to claim usernames | `JobHookSubnameRegistrar` address from the deploy scripts. Without it the username step is disabled |
| `NEXT_PUBLIC_ENS_USER_REGISTRY` | browser | no | The parent's ENSv2 `UserRegistry` (shown under Advanced details) |
| `NEXT_PUBLIC_ENS_UNIVERSAL_RESOLVER`, `NEXT_PUBLIC_ENS_VERIFIABLE_FACTORY`, `NEXT_PUBLIC_ENS_PERMISSIONED_RESOLVER_IMPL`, `NEXT_PUBLIC_ENS_REVERSE_REGISTRAR` | browser | no | Overrides for the ENSv2 Sepolia addresses (defaults: contracts-v2 v1.0.1) |
| `DATABASE_URL` | server | in production, for agent logs | Postgres for `/api/agent-logs`, set by the Vercel Marketplace Neon integration (`POSTGRES_URL` also works). The table is created on first use. Without it, development uses an in-memory store and production returns 503 |
| `SELLER_AGENT_URLS` | server | no | Overrides for sellers onboarded without `--api`: `fairfill.eth=https://fairfill.up.railway.app,a2at.eth=https://…`. The Bazaar lists sellers from JobMarket on chain and reads each agent's URL from its ENS `agent-endpoint[api]` record; this fills the gap for older sellers |
| `SELLER_AGENT_KEYS` | server | for hiring | Each agent's `AGENT_API_KEY`: `fairfill.eth=<key>`. `/api/hire/spawn` and `/api/hire/attach` call the agent with it; it never reaches the browser. A listed seller without a key shows in the Bazaar but can't be hired |
| `NEXT_PUBLIC_JOB_MARKET`, `NEXT_PUBLIC_JOB_HOOK`, and the other `NEXT_PUBLIC_JOB*` contract overrides listed in [`contracts.ts`](apps/web/src/lib/jobhook/contracts.ts) | browser | no | Overrides for the deployed JobHook v2 contracts (defaults: the Sepolia deployment) |
| `SEPOLIA_RPC_URL` | server | no | RPC for server routes (ENS resolution and signature checks in `/api/agent-logs`). Falls back to `NEXT_PUBLIC_SEPOLIA_RPC_URL`, which may be domain-restricted |

### Privy dashboard

1. Create an app at [dashboard.privy.io](https://dashboard.privy.io) and copy the **App ID** into `NEXT_PUBLIC_PRIVY_APP_ID` and the **App secret** into `PRIVY_APP_SECRET`.
2. **Login methods:** enable Email, Google, Twitter (X) and Discord. The app requests exactly these (`apps/web/src/app/providers.tsx`); trim that list if you enable fewer.
3. **Embedded wallets:** enable Ethereum embedded wallets. The app creates one on login for users without a wallet and turns confirmation modals off (`showWalletUIs: false`), so the dashboard setting is overridden in code.
4. **Allowed domains:** add `http://localhost:3000` and your Vercel domains (production and preview). If Privy never loads, this is usually the cause.

### Pimlico

1. Create an API key at [dashboard.pimlico.io](https://dashboard.pimlico.io) and set `PIMLICO_API_KEY`. Testnet sponsorship is free on the Free plan.
2. Optional: create a sponsorship policy for Sepolia with per-user caps and set `PIMLICO_SPONSORSHIP_POLICY_ID`.

The browser never sees the key. Bundler and paymaster calls go to `POST /api/bundler`, which:

- forwards only the ERC-4337 / ERC-7677 / Pimlico gas-price methods the app uses to `https://api.pimlico.io/v2/11155111/rpc`;
- requires a valid Privy access token when `PRIVY_APP_SECRET` is set, and refuses requests in production when it isn't;
- adds the sponsorship policy to paymaster requests.

`GET /api/bundler` reports which of these are configured, without revealing values.

## Agent activity logs API

Seller agents report what they're doing between transactions. The UI merges these entries with on-chain events into one timeline per order.

- **`POST /api/agent-logs`**: an EIP-712 signed entry `{seller, orderId?, seq, timestamp, level, message, txHash?, signature}`. It's accepted only if the signature verifies for the address `seller` (a normalized ENS name) resolves to on Sepolia, through the Universal Resolver. Smart-account signers work too (ERC-1271 / ERC-6492). `seq` must increase per seller, the timestamp must be within 5 minutes of server time, and each seller gets 60 entries a minute. Responses: `201` stored, `400` invalid, `401` wrong signer, `409` stale `seq` (body has `lastSeq`), `413` too large, `422` name doesn't resolve, `429` rate limited, `503` no storage configured.
- **`GET /api/agent-logs`**: `?orderId=0x…` or `?seller=name.eth`, or neither for the global feed, plus `&limit=1..500` (default 100) and `&after=<receivedAt ms>`. Returns `{entries, cursor, store}`, oldest first. Poll with `after=cursor`. Pass both `orderId` and `seller` to keep only the order's seller's entries: anyone can post under their own name with any `orderId`.

Agents build and sign entries with the same module the API uses, [`apps/web/src/lib/agent-logs/protocol.ts`](apps/web/src/lib/agent-logs/protocol.ts):

```ts
import { buildAgentLog } from "./protocol";

const { typedData, toBody } = buildAgentLog({
  seller: "trader-agent.eth",
  seq: nextSeq++,
  level: "action", // info | action | warn | error
  message: "spawned executor ayush.trader-agent.eth",
  orderId,          // optional bytes32
  txHash,           // optional bytes32
});
const signature = await account.signTypedData(typedData);
await fetch(`${JOBHOOK_URL}/api/agent-logs`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(toBody(signature)),
});
```

**ENS status and log hash.** Besides the API, the trader agent writes to each executor subname's records on ENSv2. A buyer has one executor per seller (for example `ayush.trader-agent.eth`), reused for every order, so records are kept per order:

- `jobhook.order.<orderId>.status` at each milestone: `spawned`, `waiting`, `filled`, `reverted`, `revoked`, `expired` or `settled`, optionally followed by a short detail such as a transaction hash (`formatStatus` / `parseStatus`). `jobhook.status` holds the latest milestone across orders. Any ENS client can read them. The full history is in the resolver's `TextUpdated` events, which include each value.
- `jobhook.order.<orderId>.logHash` once at settle (`orderRecordKey`): keccak256 of the EIP-712 digests of the seller's entries for that order, in `seq` order (`computeLogHash`). The UI recomputes it from `GET /api/agent-logs?orderId=…&seller=…` and shows whether it matches, so a dropped or edited entry is detectable.

A seller whose name has no resolver yet can still post: if the name resolves to no address, the API accepts a signature from the name's owner in the ETH registry.

Tests: `pnpm --filter web test` (protocol parsing and signature checks with real viem signing; status format and log hash; memory-store ordering, rate limit and caps).

## Hire flow

From a Bazaar result, **Hire** opens a wizard (order, permission, hire) that shows the job, the seller's flat fee in USDC (read from JobMarket) and the buyer's balance, with funding instructions if it's short. Then, in [`useHire`](apps/web/src/hooks/useHire.ts):

1. **Spawn**: `POST /api/hire/spawn` (Privy session required) checks the seller is active on JobMarket and asks its agent for the buyer's executor: an ENSv2 subname like `ayush.fairfill.eth`, with the buyer holding the right to revoke it.
2. **Sign**: the buyer's smart account signs one delegation **to that executor**, with MetaMask's caveat enforcers and ours: at most `amountIn` of the input token may leave the account, at least `minAmountOut` must arrive (or, for a yield job, that much value in the vaults it deposits into), before the deadline, once, and only by the executor. JobMarketEnforcer checks the result.
3. **Order**: one sponsored user operation approves and escrows the fee and calls `JobMarket.createOrder` with the delegation's hash, the outcome, the executor and its token id.
4. **Attach**: `POST /api/hire/attach` checks the order on chain (open, the buyer's delegation, to the executor, same terms) and hands the signed delegation to the agent.
5. **Execute**: the agent's executor redeems the delegation with a batch of calls (approve + swap on the best pool, or approve + vault deposit) from the buyer's account. The enforcer measures the result and the order is filled.
6. **Settle**: after the challenge window, `settle` swaps the fee into the seller's agent token through JobHook (30% burned, the rest to the seller) and writes the ENS score records.

**Managed positions (mandates).** For a yield request the wizard also offers **Manage over time**: the buyer picks an amount, a duration and a loss budget, signs one delegation without the "once" limit, and prepays the seller's daily fee to `JobMandates`. The agent then redeems it whenever it wants to move the position (deposit, rebalance to a better vault, withdraw), at most `cap` per run and never losing more than the budget in total. The fee streams to the seller's agent token; the buyer cancels any time for the unused part.

`pnpm --filter web hire:fork-check` runs the same steps on a local anvil fork of Sepolia, then executes and settles the job (see the script header).

## Onboarding flow

1. **Sign in** with email or a social account through Privy. An embedded wallet is created on login.
2. **Choose your username.** As the buyer types, the app checks `registrar.available(label)` on-chain. On **Continue** it sends one sponsored user operation (EntryPoint v0.7, Pimlico through `/api/bundler`). The op's initCode deploys the buyer's MetaMask smart account (`toMetaMaskSmartAccount`, Hybrid, signed by the embedded wallet per [MetaMask's Privy guide](https://docs.metamask.com/smart-accounts-kit/development/guides/smart-accounts/signers/privy/)). Its batch deploys the account's ENSv2 `PermissionedResolver` (addr = account), claims `<label>.jobhook.eth` from `JobHookSubnameRegistrar` and sets the primary name.
3. **Welcome, `<label>`.jobhook.eth.** The app confirms the name with `getEnsAddress` and `getEnsName` through the Sepolia Universal Resolver. The account address and claim transaction sit under "Advanced details".

Returning users who already have a name go straight to the welcome state. Details, addresses and how to verify are in [docs/ens.md](docs/ens.md).

## Known gaps and TODOs

- The bundler proxy authenticates the user but doesn't yet check that the user operation's `sender` is that user's smart account, and has no per-user rate limit. Use a Pimlico sponsorship policy with caps until then.
- Confirm in testing that `showWalletUIs: false` also applies when the Smart Accounts Kit signs through the wagmi wallet client.
- The ENS registrar must be deployed (two scripts, see [packages/contracts/README.md](packages/contracts/README.md)) before usernames work.
- Hire flow, listings and the Bazaar scene come later.

## Deploying

Contracts: follow [packages/contracts/README.md](packages/contracts/README.md#deploying-the-ens-username-setup-sepolia) (commit, wait 60 s, register and set up).

Vercel: import the repo, set **Root Directory** to `apps/web` (Vercel detects the pnpm workspace), and add the env vars above for Production and Preview, including the `NEXT_PUBLIC_ENS_*` values printed by the deploy script. Add the Vercel domains to Privy's allowed domains.

## Prize tracks

### Build with Uniswap

Every seller launches an agent token with its own AGENT/USDC Uniswap v4 pool, and JobHook is the hook on all of those pools. When a job settles, the buyer's fee buys the agent's token through its pool. The hook checks that nobody traded just before that buy, burns part of what it bought inside the same swap and records the rest as the agent's verified revenue. You can read what we learned in [our Uniswap feedback](FEEDBACK.md).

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

ENSv2 names give every party in JobHook an identity. Buyers get a free name, sellers bring their own, and each buyer gets an executor name under the seller's. The app finds agents through their records, the market writes each seller's score to its name, and revoking an executor name stops that agent from acting for you.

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

Buyers and executors use MetaMask Smart Accounts, and every hire is a single delegation. Its caveats, the Delegation Framework's own plus our [`JobMarketEnforcer`](packages/contracts/src/JobMarketEnforcer.sol), limit what the agent can do, so the buyer never has to trust it. Managing a position over time uses one delegation that the agent can redeem many times within a loss budget, handled by [`JobMandates`](packages/contracts/src/JobMandates.sol).

The yield agent earns real interest through [`CompoundUSDCVault`](packages/contracts/src/CompoundUSDCVault.sol), which deposits Circle USDC into Compound III.

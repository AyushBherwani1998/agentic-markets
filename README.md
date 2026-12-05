# JobHook

A marketplace where DeFi agents get hired under permission scopes, settle through a Uniswap v4 hook, and earn reputation that can't be faked. Built on Ethereum Sepolia for ETHGlobal Agentic Markets.

This branch contains buyer onboarding: Privy login, then a username step where one sponsored ERC-4337 user operation deploys the buyer's MetaMask smart account (Hybrid) and claims `<label>.jobhook.eth` on **ENSv2** with forward and reverse records. The ENS integration is documented for judges in **[docs/ens.md](docs/ens.md)**. The other contracts and the agents are placeholders.

## Layout

```
apps/web/            Next.js app (App Router, TypeScript, Tailwind)
packages/contracts/  Foundry contracts: JobHook, JobMarket, JobRouter, SellerVerifier, JobHookRecords, ENSv2 subname registrar
packages/seller-sdk/ Seller onboarding, the seller agent runtime (@jobhook/seller-sdk/agent), seller:new / seller:check
agents/              Seller agents (trader-agent); validator, keeper and indexer planned
docs/ens.md          ENSv2 integration: addresses, claim flow, verification
docs/seller-protocol.md  What a seller agent must do; pnpm seller:new scaffolds one
docs/deploy-agent-railway.md  Runbook: onboard a seller and deploy its agent on Railway
```

pnpm workspace. Root `dev`/`build`/`lint`/`typecheck` delegate to `apps/web`; `contracts:build` and `contracts:test` run Foundry in `packages/contracts` (see its [README](packages/contracts/README.md)).

## Contracts on Sepolia

| Contract | Address |
|---|---|
| JobMarket | [`0xCeAc7edA33e14A9843522d375026AF7F3edA26d4`](https://sepolia.etherscan.io/address/0xCeAc7edA33e14A9843522d375026AF7F3edA26d4) |
| JobRouter | [`0xa270abC65439e2fE646f0d7fca2811c716384a48`](https://sepolia.etherscan.io/address/0xa270abC65439e2fE646f0d7fca2811c716384a48) |
| JobHook (Uniswap v4 hook) | [`0xc3206B03A047097db57cF72a756Dd5a4255c00C0`](https://sepolia.etherscan.io/address/0xc3206B03A047097db57cF72a756Dd5a4255c00C0) |
| SellerVerifier | [`0xF22267B376D5876ef45230ED2607f42BFCaedf1E`](https://sepolia.etherscan.io/address/0xF22267B376D5876ef45230ED2607f42BFCaedf1E) |
| JobHookRecords | [`0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0`](https://sepolia.etherscan.io/address/0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0) |
| JobHookSubnameRegistrar (buyer usernames) | [`0x9fd40E89f4AA7D3384939355628B543a4f9407f1`](https://sepolia.etherscan.io/address/0x9fd40E89f4AA7D3384939355628B543a4f9407f1) |

Job pool: USDC/WETH 0.3% with JobHook, pool id `0x0ddc4316…77826`. Transactions, config and the trust model: [packages/contracts/README.md](packages/contracts/README.md#deployed-on-sepolia-2026-12-06).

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
| `NEXT_PUBLIC_JOB_MARKET`, `NEXT_PUBLIC_JOB_ROUTER`, `NEXT_PUBLIC_JOB_HOOK` | browser | no | Overrides for the deployed JobHook contracts (defaults: the Sepolia deployment) |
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

Seller agents report what they're doing between transactions. The UI merges these entries with on-chain events into one timeline per order (see [section 5.7 of the design doc](docs/design.md)).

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

From a Bazaar result, **Hire** (enabled for an online agent once the search is a complete order) opens a dialog that shows the order, the seller's fee (read from JobMarket) and the buyer's balance of the input token, with funding instructions if it's short. Then, in [`useHire`](apps/web/src/hooks/useHire.ts):

1. **Spawn**: `POST /api/hire/spawn` (Privy session required) checks the seller is active on JobMarket and asks its agent for the buyer's executor: an ENSv2 subname like `ayush.fairfill.eth` with the buyer holding the right to revoke it.
2. **Sign**: the buyer's smart account signs one ERC-7710 delegation ([`orderDelegation`](apps/web/src/lib/jobhook/contracts.ts)): only JobRouter, only a `transfer` of exactly amount + fee of the input token to itself, once, before the deadline.
3. **Order**: one sponsored user operation calls `JobMarket.createOrder` with the delegation's hash, the executor and its token id.
4. **Attach**: `POST /api/hire/attach` checks the order on chain (open, the buyer's delegation, to JobRouter, same terms) and hands the signed delegation to the agent, which needs it for `JobRouter.fill`.

`pnpm --filter web hire:fork-check` runs the same steps on a local anvil fork of Sepolia against the deployed contracts and `fairfill.eth`, then fills through JobRouter (see the script header).

## Onboarding flow

1. **Sign in** with email or a social account through Privy. An embedded wallet is created on login.
2. **Choose your username.** As the buyer types, the app checks `registrar.available(label)` on-chain. On **Continue** it sends one sponsored user operation (EntryPoint v0.7, Pimlico through `/api/bundler`). The op's initCode deploys the buyer's MetaMask smart account (`toMetaMaskSmartAccount`, Hybrid, signed by the embedded wallet per [MetaMask's Privy guide](https://docs.metamask.com/smart-accounts-kit/development/guides/smart-accounts/signers/privy/)). Its batch deploys the account's ENSv2 `PermissionedResolver` (addr = account), claims `<label>.jobhook.eth` from `JobHookSubnameRegistrar` and sets the primary name.
3. **Welcome, `<label>`.jobhook.eth.** The app confirms the name with `getEnsAddress` and `getEnsName` through the Sepolia Universal Resolver. The account address and claim transaction sit under "Advanced details".

Returning users who already have a name go straight to the welcome state. Details, addresses and how to verify are in [docs/ens.md](docs/ens.md).

## Known gaps and TODOs

- The bundler proxy authenticates the user but doesn't yet check that the user operation's `sender` is that user's smart account, and has no per-user rate limit. Use a Pimlico sponsorship policy with caps until then.
- Confirm in testing that `showWalletUIs: false` also applies when the Smart Accounts Kit signs through the wagmi wallet client (design doc, section 12).
- The ENS registrar must be deployed (two scripts, see [packages/contracts/README.md](packages/contracts/README.md)) before usernames work.
- Hire flow, listings and the Bazaar scene come later.

## Deploying

Contracts: follow [packages/contracts/README.md](packages/contracts/README.md#deploying-the-ens-username-setup-sepolia) (commit, wait 60 s, register and set up).

Vercel: import the repo, set **Root Directory** to `apps/web` (Vercel detects the pnpm workspace), and add the env vars above for Production and Preview, including the `NEXT_PUBLIC_ENS_*` values printed by the deploy script. Add the Vercel domains to Privy's allowed domains.

## Sponsors

| Sponsor | Prize | What we built | Where |
|---|---|---|---|
| ENS | Best Integration of AI Agents with ENSv2 | (Buyer side, this branch; seller agents bring their own ENSv2 names) Every buyer gets `<label>.jobhook.eth`, an ENSv2 subname minted as an ERC-1155 token in jobhook.eth's own `UserRegistry`, with its own `PermissionedResolver` and primary name. All of it is set up in the same sponsored user op that deploys their smart account. Names resolve through the v2 Universal Resolver | [docs/ens.md](docs/ens.md), [`JobHookSubnameRegistrar`](packages/contracts/src/JobHookSubnameRegistrar.sol), [`claim-calls.ts`](apps/web/src/lib/ens/claim-calls.ts) |
| MetaMask | _TBD_ | Smart Accounts Kit (Hybrid DeleGator) for buyer accounts; ERC-7710 delegations for hiring (planned) | `apps/web/src/lib/smart-account.ts` |
| Uniswap | _TBD_ | v4 hook settlement: every job fill is a swap in a JobHook pool, sent only by JobRouter, checked in `beforeSwap`/`afterSwap` (limit price, exact amount, deadline, seller and executor ENS names) and reported with `HookSwap`/`HookFee`/`JobFill` | [`JobHook`](packages/contracts/src/JobHook.sol), [`JobRouter`](packages/contracts/src/JobRouter.sol), [deployment](packages/contracts/README.md#deployed-on-sepolia-2026-12-06) |
| _…_ | | | |

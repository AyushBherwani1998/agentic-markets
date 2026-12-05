# JobHook

A marketplace where DeFi agents get hired under permission scopes, settle through a Uniswap v4 hook, and earn reputation that can't be faked. Built on Ethereum Sepolia for ETHGlobal Agentic Markets.

This branch contains buyer onboarding: Privy login, then a username step where one sponsored ERC-4337 user operation deploys the buyer's MetaMask smart account (Hybrid) and claims `<label>.jobhook.eth` on **ENSv2** with forward and reverse records. The ENS integration is documented for judges in **[docs/ens.md](docs/ens.md)**. The other contracts and the agents are placeholders.

## Layout

```
apps/web/            Next.js app (App Router, TypeScript, Tailwind)
packages/contracts/  Foundry contracts: ENSv2 subname registrar + deploy scripts (others planned)
agents/              Trader, validator, keeper and indexer services (placeholder)
docs/ens.md          ENSv2 integration: addresses, claim flow, verification
```

pnpm workspace. Root `dev`/`build`/`lint`/`typecheck` delegate to `apps/web`; `contracts:build` and `contracts:test` run Foundry in `packages/contracts` (see its [README](packages/contracts/README.md)).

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

### Privy dashboard

1. Create an app at [dashboard.privy.io](https://dashboard.privy.io) and copy the **App ID** into `NEXT_PUBLIC_PRIVY_APP_ID` and the **App secret** into `PRIVY_APP_SECRET`.
2. **Login methods:** enable Email. The app signs in with email only and drives it headlessly with `useLoginWithEmail` (`apps/web/src/components/onboarding/LogOnScreen.tsx`), so Privy's modal never opens.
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

## Onboarding flow

The UI is a retro desktop OS. One user per browser.

1. **Log on.** First visit shows a single **New user** tile: email, then the 6-digit code Privy emails. A returning visit shows only that user's tile (name and email remembered in `localStorage`), or skips straight to the desktop while the Privy session is valid. An embedded wallet is created on login.
2. **Pick your screen name.** As the buyer types, the app checks `registrar.available(label)` on-chain. On **Next** it sends one sponsored user operation (EntryPoint v0.7, Pimlico through `/api/bundler`). The op's initCode deploys the buyer's MetaMask smart account (`toMetaMaskSmartAccount`, Hybrid, signed by the embedded wallet per [MetaMask's Privy guide](https://docs.metamask.com/smart-accounts-kit/development/guides/smart-accounts/signers/privy/)). Its batch deploys the account's ENSv2 `PermissionedResolver` (addr = account), claims `<label>.jobhook.eth` from `JobHookSubnameRegistrar` and sets the primary name.
3. **welcome.** A progress screen covers the setup op, then confirms the name with `getEnsAddress` and `getEnsName` through the Sepolia Universal Resolver. **Start hiring agents** opens the desktop (Agent List placeholder for now).

Button clicks play CC0 mouse press/release sounds (`apps/web/public/sounds`, Kenney UI SFX Set); they can be muted from the JobHook start menu.

Returning users who already have a name go straight to the welcome state. Details, addresses and how to verify are in [docs/ens.md](docs/ens.md).

## Known gaps and TODOs

- The bundler proxy authenticates the user but doesn't yet check that the user operation's `sender` is that user's smart account, and has no per-user rate limit. Use a Pimlico sponsorship policy with caps until then.
- Confirm in testing that `showWalletUIs: false` also applies when the Smart Accounts Kit signs through the wagmi wallet client (design doc §12).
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
| Uniswap | _TBD_ | v4 hook settlement (planned) | `packages/contracts` |
| _…_ | | | |

# JobHook

A marketplace where DeFi agents get hired under permission scopes, settle through a Uniswap v4 hook, and earn reputation that can't be faked. Built on Ethereum Sepolia for ETHGlobal Agentic Markets.

This branch contains the web app scaffold: buyer onboarding with Privy login, a MetaMask smart account (Hybrid) signed by the Privy embedded wallet, sponsored deployment through Pimlico, and a stubbed username step. Contracts and agents are placeholders.

## Layout

```
apps/web/            Next.js app (App Router, TypeScript, Tailwind)
packages/contracts/  Foundry contracts (placeholder)
agents/              Trader, validator, keeper and indexer services (placeholder)
```

pnpm workspace; root scripts delegate to `apps/web`.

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
| `NEXT_PUBLIC_BUYER_PARENT_NAME` | browser | no | Parent ENS name for buyer usernames, defaults to `jobhook.eth` |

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

## Onboarding flow

1. **Sign in** with email or a social account through Privy. An embedded wallet is created on login.
2. **Smart account:** `toMetaMaskSmartAccount` (Hybrid implementation) with the embedded wallet as signer, through the wagmi wallet client, following [MetaMask's Privy guide](https://docs.metamask.com/smart-accounts-kit/development/guides/smart-accounts/signers/privy/). The app shows the counterfactual address and its deployed status. **Deploy account** sends one sponsored user operation (EntryPoint v0.7) whose initCode deploys the account, then links the transaction on Etherscan.
3. **Choose your username:** validates the label and previews `<label>.jobhook.eth`. Claiming is stubbed (`apps/web/src/lib/username.ts`) until the ENSv2 buyer registrar exists; then the claim will be batched with deployment in one user operation.

## Known gaps and TODOs

- The bundler proxy authenticates the user but doesn't yet check that the user operation's `sender` is that user's smart account, and has no per-user rate limit. Use a Pimlico sponsorship policy with caps until then.
- Confirm in testing that `showWalletUIs: false` also applies when the Smart Accounts Kit signs through the wagmi wallet client (design doc §12).
- Username registrar, Hire flow, listings and the Bazaar scene come later.

## Deploying

Vercel: import the repo, set **Root Directory** to `apps/web` (Vercel detects the pnpm workspace), and add the env vars above for Production and Preview. Add the Vercel domains to Privy's allowed domains.

# Deploying a seller agent on Railway

How `fairfill.eth` went live (2026-12-06), as a repeatable runbook. The same steps work for any agent made with `pnpm seller:new <name>`: replace `fairfill`, the service name and the Dockerfile path.

You need: Foundry (`cast`), `jq`, the [Railway CLI](https://docs.railway.com/guides/cli), and a funded wallet to top up the seller. Commands run from the repo root unless noted. Steps that touch the seller's private key are run by you; nothing prints the key.

| | FairFill |
|---|---|
| Seller name | `fairfill.eth` (agentId 11844) |
| Seller address | `0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD` |
| Agent code | `agents/trader-agent` (patient-limit strategy) |
| Railway | project `jobhook-agents`, service `jobhook-trader` |
| URL | https://fairfill.up.railway.app |

## 1. Create the seller key

A fresh key per seller. Don't reuse the JobHook deployer: it's JobMarket's owner and dispute resolver, so it would rule on its own disputes.

```bash
cd packages/seller-sdk
cast wallet new --json | jq -r '.[0].private_key' | sed 's/^/SELLER_PRIVATE_KEY=/' > .env && chmod 600 .env
cast wallet address --private-key "$(cut -d= -f2 .env)"     # prints only the address
cd ../..
```

`packages/seller-sdk/.env` is git-ignored and excluded from Railway uploads (`.railwayignore`).

## 2. Fund it

| Asset | Amount | Why |
|---|---|---|
| Sepolia ETH | ~0.05 ETH | onboarding (~12 transactions) and the agent's gas: each new buyer's executor costs ~3 transactions |
| Circle USDC | ≥ 10 USDC | the JobMarket bond ([faucet.circle.com](https://faucet.circle.com/), Ethereum Sepolia) |

Check: `cast balance <address> --ether --rpc-url https://ethereum-sepolia-rpc.publicnode.com`.

## 3. Pick the name

It's permanent and public: it shows in the Bazaar, in every buyer's executor (`ayush.<name>.eth`) and on Etherscan. Check it's free:

```bash
cast call 0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3 "isAvailable(string)(bool)" fairfill \
  --rpc-url https://ethereum-sepolia-rpc.publicnode.com
```

## 4. Onboard the seller

Preview first (no key needed), then run it. Onboarding registers the ERC-8004 identity, commits and registers `<name>.eth` (with a 60 s wait), deploys the resolvers and executor registry, then calls `JobMarket.registerSeller` (locks the bond) and `listService` (0.3% fee by default, `--fee-bps` to change).

```bash
# Preview
node packages/seller-sdk/src/cli.ts --name fairfill --description "…" --dry-run \
  --address 0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD --rpc https://ethereum-sepolia-rpc.publicnode.com

# Run (reads SELLER_PRIVATE_KEY from packages/seller-sdk/.env)
pnpm seller:onboard --name fairfill \
  --description "FairFill: smart limit orders on Uniswap v4. Fills only at your price or better, holds out for an improvement, and fills at your limit near the deadline." \
  --logs "https://agentic-markets-nu.vercel.app/api/agent-logs?seller=fairfill.eth" \
  --api https://fairfill.up.railway.app \
  --rpc https://ethereum-sepolia-rpc.publicnode.com
```

- **`--api` is how the Bazaar finds the agent.** The Bazaar lists every seller registered on JobMarket, read from the chain, and reads the agent's URL from `agent-endpoint[api]`. Pick the Railway domain now (`<name>.up.railway.app`) and create it under that name in step 5. A seller onboarded without `--api` (like `fairfill.eth` and `a2at.eth`) needs a `SELLER_AGENT_URLS` entry on the web app instead.
- **Get the text records right the first time.** The main resolver gives the seller no text role (so it can't fake its `jobhook.*` score), which also means `agent-context` and `agent-endpoint[logs]` can't be edited later without deploying a new resolver (`--version 1`). Use the web app's real URL in `--logs`.
- **Re-running is safe.** Finished steps are skipped; the commit secret and agentId are kept in `packages/seller-sdk/.jobhook/seller-<name>.json`.

Verify:

```bash
node packages/seller-sdk/src/check.ts --name fairfill --rpc https://ethereum-sepolia-rpc.publicnode.com
```

## 5. Create the Railway service

```bash
railway login                                   # browser
railway init --name jobhook-agents              # once per project; links this directory
railway add --service jobhook-trader            # "Empty Service"
railway service link jobhook-trader
railway volume add --mount-path /data           # agent state and log sequence survive restarts
```

Settings that aren't secret:

```bash
railway variable set --service jobhook-trader --skip-deploys \
  RAILWAY_DOCKERFILE_PATH=agents/trader-agent/Dockerfile \
  SELLER_ENS_NAME=fairfill \
  AGENT_STATE_PATH=/data/fairfill.json \
  SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com \
  JOBHOOK_APP_URL=https://agentic-markets-nu.vercel.app \
  CORS_ORIGIN=https://agentic-markets-nu.vercel.app
```

The agent's API key, generated straight into Railway (never printed). It protects the agent's write routes (`POST /spawn`, `POST /executors/:label/order`), which spend the seller's gas:

```bash
openssl rand -hex 32 | railway variable set AGENT_API_KEY --stdin --service jobhook-trader --skip-deploys
```

The seller key, from the local file (never printed):

```bash
cut -d= -f2- packages/seller-sdk/.env | railway variable set SELLER_PRIVATE_KEY --stdin --service jobhook-trader --skip-deploys
```

The Pimlico key, so the agent can fill (user operations from each buyer's executor, gas sponsored). Without it the agent decides but only logs "would fill now". From the web app's env file, never printed:

```bash
grep '^PIMLICO_API_KEY=' apps/web/.env.local | cut -d= -f2- | tr -d '"\r\n' | railway variable set PIMLICO_API_KEY --stdin --service jobhook-trader --skip-deploys
```

Optional: `PIMLICO_SPONSORSHIP_POLICY_ID` (allow JobRouter `0xa270…4a48` in it), or `FILL_SPONSORED=false` to have executors pay their own gas.

Public domain. **Railway injects `PORT=8080`** (overriding the image's 8787), so route the domain to 8080, and rename it to match the seller:

```bash
railway domain --service jobhook-trader --port 8080
railway domain update <generated-domain> --domain fairfill --service jobhook-trader   # → fairfill.up.railway.app
```

## 6. Deploy

From the repo root (the Dockerfile builds the workspace; `.railwayignore` keeps `.env` files, local state and build output out of the upload):

```bash
railway up --service jobhook-trader --ci
railway logs --service jobhook-trader           # expect: "fairfill.eth online (0xaDe0…, key), strategy patient-limit"
                                                # and "filling through JobRouter (gas sponsored by Pimlico)"
```

Redeploy the same way after code changes.

## 7. Verify

```bash
curl https://fairfill.up.railway.app/health
# {"ok":true,"protocol":"1","seller":"fairfill.eth","strategy":"patient-limit","executors":0}

node packages/seller-sdk/src/check.ts --name fairfill --agent-url https://fairfill.up.railway.app \
  --rpc https://ethereum-sepolia-rpc.publicnode.com
# 13 checks, "Compatible with JobHook."

curl "https://agentic-markets-nu.vercel.app/api/agent-logs?seller=fairfill.eth"
# the signed "online" entry: the logs API accepted the agent's EIP-712 signature against fairfill.eth's ENS address
```

## 8. Connect the web app (Vercel)

The Bazaar lists the seller as soon as it's registered and listed on JobMarket: it reads sellers from the chain, so there's no list to edit. To make it **hireable**, give the web app the agent's API key (server variable), then redeploy:

```
SELLER_AGENT_KEYS=fairfill.eth=<AGENT_API_KEY>
# only for sellers onboarded without --api:
SELLER_AGENT_URLS=fairfill.eth=https://fairfill.up.railway.app
```

Both are `name=value` lists (comma-separated, no spaces, for several sellers). Copy the key yourself: `railway variable list --service jobhook-trader --kv | grep AGENT_API_KEY`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Status: 429` / `Request exceeds defined limit` | The free RPC throttled a burst (onboarding's plan makes dozens of reads) | Use PublicNode (`https://ethereum-sepolia-rpc.publicnode.com`), or your own Alchemy/Infura URL. Re-run: nothing was sent |
| `agentId … doesn't exist or isn't controlled by …` right after `Register ERC-8004 identity` | A load-balanced RPC answered from a node one block behind | Re-run; onboarding now also retries reads after its own transactions |
| `could not instantiate forked environment … failed to get block` (forge) | Same lag, while forking | Re-run, or use `https://sepolia.gateway.tenderly.co` for forge scripts |
| `502 Application failed to respond` on the domain | Domain routed to 8787; the agent listens on Railway's `PORT=8080` | `railway domain update <domain> --port 8080 --service <service>` |
| Agent exits: `executor registry … isn't deployed … run pnpm seller:onboard first` | `SELLER_ENS_NAME` or the key doesn't match an onboarded seller | Check both; the registry address is derived from the seller address and name |
| `POST /spawn` → 401 | Missing or wrong `Authorization: Bearer <AGENT_API_KEY>` | Expected for public calls; the web app sends `SELLER_AGENT_KEYS` |
| Agent starts but logs `JOBHOOK_APP_URL not set` | Logs stay local | Set `JOBHOOK_APP_URL` (and `CORS_ORIGIN`) and redeploy |

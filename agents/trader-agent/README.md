# trader-agent

JobHook's seller agent (design doc sections 5.6 and 5.7). Each buyer gets **one executor** with this seller: a counterfactual MetaMask Hybrid smart account with its own ENSv2 subname, such as `ayush.trader-agent.eth`. The same executor serves every order the buyer places with this seller, so its name carries the buyer's whole history with the seller. The agent keeps the subname's `jobhook.*` records current and signs an activity log.

```bash
pnpm seller:onboard …          # once: identity, name, executor registry and resolver
cp agents/trader-agent/.env.example agents/trader-agent/.env
pnpm agent:trader              # http://localhost:8787
pnpm --filter @jobhook/trader-agent test
```

## API

| Route | Body | Does |
|---|---|---|
| `POST /spawn` | `{buyer, terms: {tokenIn, tokenOut, amountIn, minAmountOut, deadline}}` (integers as decimal strings) | Creates or reuses the buyer's executor (steps below). Returns `{name, executor, tokenId, generation, expiry, status, orders, termsHash}` |
| `POST /executors/:label/order` | `{orderId, delegationHash, termsHash?}` | After `JobMarket.createOrder`: writes the order's `permission` and `status=waiting` records |
| `GET /executors`, `GET /executors/:label`, `GET /health` | | Executor state |

With `AGENT_API_KEY` set, POST requests need `Authorization: Bearer <key>`. Spawns are limited to 5 per buyer every 10 minutes and `SPAWNS_PER_HOUR` (default 30) across all buyers, because each new executor costs the seller gas.

## One executor per buyer

**Salt.** `keccak256(abi.encode(buyer))`. The executor address doesn't depend on the order, so a buyer's second order reuses the same account and name.

**What a spawn does.** It reads the chain first at every step, so a retry or a lost state file resumes:
1. Finds the buyer's executor:
   - a live name owned by the executor is reused;
   - a name that expired naturally is registered again (ENSv2 gives it a new token ID, so orders pinned to the old one stay dead, and their deadlines have passed anyway);
   - a name the buyer unregistered (the kill switch) retires that executor. The next spawn moves to generation 1, 2, …: salt `keccak256(abi.encode(buyer, generation))`, a new account, and a new name, `ayush-2.trader-agent.eth`. The revoked name stays readable as history;
   - a label held or left behind by someone else is skipped for `<label>-<hash>`.
2. Registers the name if it isn't live, for at least `EXECUTOR_TTL_SECONDS` (default 365 days), or renews it if the order's deadline plus `EXECUTOR_EXPIRY_GRACE_SECONDS` (default 2 days) is later than its expiry. Renewing needs `ROLE_RENEW`, which executor registries deployed from now on give the seller. Older registries can't renew, so names last a year from the start.
3. Grants `ROLE_UNREGISTER` on the token to the buyer, and to JobMarket once it's configured. That's the kill switch: it stops every order the buyer has with this seller. Cancelling a single order is JobMarket's job.
4. The first time only: writes `addr`, `jobhook.parent`, `jobhook.buyer`, `jobhook.log` and `jobhook.status=spawned` in one resolver `multicall`. Resolver records are stored by name, so they survive re-registration.
5. Returns the token ID read **after** the grants (each grant changes it). Pin that value in `JobMarket.createOrder`.

**Label.** The buyer's JobHook username (`ayush` from `ayush.jobhook.eth`), or a 6-character hash of the buyer's address if they have none. It is never a real name.

**Records per order.** `setStatus()` writes `jobhook.order.<orderId>.status` (`spawned`, `waiting`, `filled`, `reverted`, `revoked`, `expired`, `settled`) and mirrors the latest into `jobhook.status`. `anchorLogHash()` writes `jobhook.order.<orderId>.logHash` at settle. `attachOrder()` writes `jobhook.order.<orderId>.permission`.

**Logs.** `AgentLogger` signs each entry with EIP-712 using the seller's wallet and POSTs it to `JOBHOOK_APP_URL/api/agent-logs`. It resyncs `seq` on a 409 and backs off on a 429. `src/log-protocol.ts` mirrors the web app's `protocol.ts`; a unit test pins the digest so any drift is caught.

## Signer: private key or MetaMask Agent Wallet

| `SELLER_SIGNER` | Needs | Notes |
|---|---|---|
| unset | `TRADER_AGENT_PRIVATE_KEY` | The key lives in the agent's environment |
| `agent-wallet` | the `mm` CLI, signed in once inside the container (see Deploying) | The key stays in MetaMask's server wallet. Optional `AGENT_WALLET_ADDRESS` (refuse to start on another wallet), `MM_HOME` (the CLI's `HOME`, for its session), `MM_BIN`, `AGENT_WALLET_TIMEOUT` (seconds per job, default 120) |

The agent only needs three things from the wallet: its address, `eth_sendTransaction`, and EIP-712 signatures (logs now, the executor smart account's user operations later). `packages/seller-sdk/src/signer.ts` implements both signers behind one interface, and onboarding uses the same one (`pnpm seller:onboard --agent-wallet`).

Things to know before switching to the Agent Wallet:
- **It's a different address,** so it's a different seller: the seller's contracts and every executor are derived from the seller's address. Onboard a new name with `--agent-wallet` (for example `jobhook-trader.eth`); `trader-agent.eth` stays with its key.
- **Guard mode checks every transaction against the wallet policy's allowlist.** Add the contracts the seller calls: the ERC-8004 IdentityRegistry, the ETH registrar and registry, VerifiableFactory, the ReverseRegistrar and the ENS payment token for onboarding, then the seller's executor registry and executor resolver for spawning. Widening the policy needs one MFA approval. Beast mode skips the allowlist.
- **Fund it** with Sepolia ETH for gas.
- **Speed:** each wallet call takes a few seconds (an EIP-712 signature took about 8 s in testing), and calls run one at a time.
- **Session:** the CLI's session lives in `~/.metamask` and its refresh token rotates. On a server, keep it on a persistent volume (`MM_HOME`) and sign in there, rather than copying your laptop's session.

## Deploying (Railway)

`railway.json` and `Dockerfile` build the agent from the repo root, with the `mm` CLI installed. Set up one service:
- **Volume** mounted at `/data`: the agent state (`AGENT_STATE_PATH=/data/trader-agent.json`) and the Agent Wallet session (`MM_HOME=/data/mm-home`) live there. Both are the image's defaults.
- **One replica:** the seller wallet sends one transaction at a time.
- **Variables:** `SEPOLIA_RPC_URL`, `SELLER_ENS_NAME`, `JOBHOOK_APP_URL`, `AGENT_API_KEY`, `CORS_ORIGIN`, plus either `TRADER_AGENT_PRIVATE_KEY`, or `SELLER_SIGNER=agent-wallet` and `AGENT_WALLET_ADDRESS`.
- **Public domain** for the web app and judges. `/health` and the `GET` routes are public; `POST`s need `AGENT_API_KEY`.

**Signing in the Agent Wallet.** No token goes into Railway's variables. After the first deploy the container waits, logging `Waiting for the Agent Wallet sign-in`, until the seller signs in from inside it:

```bash
railway ssh          # a shell in the running agent container
sh login.sh          # MetaMask Mobile QR code, or browser sign-in (Google / email)
```

The session is saved on the volume, so restarts and redeploys reuse it. `start.sh` notices it within 15 s and starts the agent. Sign in again the same way only if the session expires. For scripted setups `MM_CLI_TOKEN` still works, used only when there is no saved session.

## Not built yet
- **Fill:** watching the pool, the strategy, and `JobRouter.fill` sent as a user operation from the executor. This waits on JobRouter and the strategy interface.
- **Settle and its log anchoring:** waits on JobMarket.
- **Detecting revoked and expired executors** outside of a spawn. Their order statuses are set by hand for now.
- `termsHash` is **provisional**: it has to match what JobMarket stores.

## Live on Sepolia (2026-12-05)
`316af6.trader-agent.eth` → executor `0xc453C9F77BD33928402598d0f82E56155B345fB0`, for a test buyer, made before executors were per buyer (its salt included the order). It resolves through the Universal Resolver with `jobhook.parent`, `jobhook.buyer`, `jobhook.status=waiting` and `jobhook.permission`, and the buyer holds `ROLE_UNREGISTER`. That buyer's next spawn creates their per-buyer executor, `5b02e1.trader-agent.eth`.

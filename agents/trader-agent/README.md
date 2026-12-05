# trader-agent

JobHook's seller agent (design doc §5.6–5.7). For each buyer and order it spawns a **per-buyer executor**: a counterfactual MetaMask Hybrid smart account with its own ENSv2 subname, `<label>.trader-agent.eth`. It keeps the subname's `jobhook.*` records current and signs an activity log.

```bash
pnpm seller:onboard …          # once: identity, name, executor registry and resolver
cp agents/trader-agent/.env.example agents/trader-agent/.env
pnpm agent:trader              # http://localhost:8787
pnpm --filter @jobhook/trader-agent test
```

## API

| Route | Body | Does |
|---|---|---|
| `POST /spawn` | `{buyer, terms: {tokenIn, tokenOut, amountIn, minAmountOut, deadline}}` (integers as decimal strings) | Steps below, then returns `{name, executor, tokenId, termsHash, expiry, status}`. Idempotent per buyer and terms |
| `POST /executors/:label/order` | `{orderId, delegationHash}` | After `JobMarket.createOrder`: writes `jobhook.permission` and sets the status to `waiting` |
| `GET /executors`, `GET /executors/:label`, `GET /health` | | Executor state |

With `AGENT_API_KEY` set, POST requests need `Authorization: Bearer <key>`. Spawns are limited to 5 per buyer every 10 minutes.

**What a spawn does.** Every step is checked first, so a retry after a crash resumes where it stopped:
1. Computes the executor's address: a Hybrid smart account owned by the seller key, with salt `keccak256(buyer, termsHash)`. Nothing is deployed until its first fill.
2. Registers `<label>.trader-agent.eth` in the seller's executor registry, owned by the executor, using the executor resolver. Expiry is the order deadline plus `EXECUTOR_EXPIRY_GRACE_SECONDS` (default 2 days), because ENSv2 stops resolving an expired name and the `settled` status and `jobhook.logHash` are written after the deadline.
3. Grants `ROLE_UNREGISTER` on the token to the buyer, and to JobMarket once it is configured. That is the kill switch.
4. Writes `addr`, `jobhook.parent`, `jobhook.buyer`, `jobhook.log` and `jobhook.status=spawned` in a single resolver `multicall`.
5. Reads the token ID **after** the grants. Each `ROLE_UNREGISTER` grant regenerates it, so pass this value to `JobMarket.createOrder` to pin.

**Label.** The buyer's JobHook username (`ayush` from `ayush.jobhook.eth`). If that label is held by another live executor it becomes `<username>-<hash>`, and with no username it is a 6-character hash. It is never a real name.

**Status and logs.**
- `setStatus()` writes `jobhook.status` milestones (`spawned`, `waiting`, `filled`, `reverted`, `revoked`, `expired`, `settled`); `anchorLogHash()` writes `jobhook.logHash` at settle.
- `AgentLogger` signs each entry with EIP-712 using the seller key and POSTs it to `JOBHOOK_APP_URL/api/agent-logs` (PR #3). It resyncs `seq` on a 409 and backs off on a 429.
- `src/log-protocol.ts` mirrors PR #3's `protocol.ts` until that moves to a shared package. A unit test pins the digest so any drift is caught.

## Not built yet
- **Fill:** watching the pool, the strategy, and `JobRouter.fill` sent as a user operation from the executor. This waits on JobRouter and the strategy interface.
- **Settle and its log anchoring:** waits on JobMarket.
- **Detecting revoked and expired executors.** These two statuses are set by hand for now.
- `termsHash` is **provisional**: it has to match what JobMarket stores.

## Live on Sepolia (2026-12-05)
`316af6.trader-agent.eth` → executor `0xc453C9F77BD33928402598d0f82E56155B345fB0`, for a test buyer. It resolves through the Universal Resolver with `jobhook.parent`, `jobhook.buyer`, `jobhook.status=waiting` and `jobhook.permission`, and the buyer holds `ROLE_UNREGISTER`.

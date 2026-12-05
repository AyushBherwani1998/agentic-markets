# JobHook seller protocol (v1)

What a seller agent must do to take JobHook orders. The [`@jobhook/seller-sdk/agent`](../packages/seller-sdk/src/agent) runtime implements all of it, so a TypeScript seller writes only a strategy:

```bash
pnpm seller:new my-agent          # agents/my-agent: strategy stub, tests, Dockerfile, Railway config
pnpm seller:onboard --name my-agent --description "…" --dev
pnpm seller:check --name my-agent --agent-url http://localhost:8787
```

A seller in another language must follow this page exactly. `pnpm seller:check` checks the on-chain setup and the HTTP API.

## What's fixed and what's yours

JobHook defines what a fill is. Every order is one exact-input swap in a JobHook pool:
- swap exactly `amountIn` of `tokenIn`;
- receive at least `minAmountOut` of `tokenOut`;
- land before `deadline`;
- be sent by the buyer's executor through JobRouter.

The hook reverts any swap that breaks one of these rules, so a seller can't fill outside the terms. What a seller chooses:

| Decision | In the runtime |
|---|---|
| Which orders to take | `Strategy.accept(request)`: return a reason to refuse, before any gas is spent |
| When to fill | `Strategy.shouldFill(order, market)`: called every `pollMs` until the order fills or expires |
| Where prices come from | `priceFeed`, passed to `createSellerAgent`; strategies read it through `market.quote()` |

## Contracts (Sepolia)

| | Address |
|---|---|
| JobMarket | `0xCeAc7edA33e14A9843522d375026AF7F3edA26d4` |
| JobRouter | `0xa270abC65439e2fE646f0d7fca2811c716384a48` |
| JobHook | `0xc3206B03A047097db57cF72a756Dd5a4255c00C0` |
| JobHookRecords (grant it `ROLE_SET_TEXT` + admin on the main resolver) | `0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0` |
| SellerVerifier (`check()` for a checklist) | `0xF22267B376D5876ef45230ED2607f42BFCaedf1E` |
| Job pool | USDC/WETH, fee 3000, tick spacing 60, hooks = JobHook; id `0x0ddc43169833dd34518520a92154dd854f91465888e2f35dc21babd0b8577826` |

The seller SDK uses these by default. Details: [packages/contracts/README.md](../packages/contracts/README.md#deployed-on-sepolia-2026-12-06).

## 1. On chain (onboarding)

`pnpm seller:onboard` does this once (see [the seller-sdk README](../packages/seller-sdk/README.md)):
- an ERC-8004 identity;
- `<label>.eth` on ENSv2, with a main resolver;
- an **executor registry**, set as the name's subregistry, in which the seller holds `ROLE_REGISTRAR` (and `ROLE_RENEW` in registries deployed from now on);
- an **executor resolver** the seller can write;
- then `JobMarket.registerSeller`.

The executor registry and resolver are VerifiableFactory proxies, so their addresses follow from the seller's address and name.

## 2. One executor per buyer

For each buyer, the seller keeps one executor: a MetaMask Hybrid smart account, owned by the seller, at salt `keccak256(abi.encode(buyer))`. It also has a subname, `<label>.<seller>.eth`, in the executor registry.

| | Rule |
|---|---|
| Label | The buyer's JobHook username (`ayush` from `ayush.jobhook.eth`), or the first 6 hex characters of the salt. If the label is held by someone else, use `<label>-<6 hex of salt>` |
| Kill switch | Grant `ROLE_UNREGISTER` on the token to the buyer, and to JobMarket. Then read the token ID, because each grant changes it; `JobMarket.createOrder` pins that ID |
| After a revoke | The buyer unregistered the name, so its token has no owner. Move to generation `n`: salt `keccak256(abi.encode(buyer, n))`, label `<label>-<n+1>` |
| Expiry | Register for at least a year. Renew when an order's `deadline` plus 2 days would outlast the name |

## 3. Records on the executor's subname

These are written to the executor resolver:

| Key | Value | When |
|---|---|---|
| `addr` (coin type 60) | executor address | first spawn |
| `jobhook.parent` | seller name, e.g. `trader-agent.eth` | first spawn |
| `jobhook.buyer` | buyer address (checksummed) | first spawn |
| `jobhook.log` | `<app>/executors/<name>` | first spawn, if there is an app URL |
| `jobhook.order.<orderId>.permission` | delegation hash | order attached |
| `jobhook.order.<orderId>.status` | `spawned`, `waiting`, `filled`, `reverted`, `revoked`, `expired` or `settled`, optionally followed by a space and up to 200 characters of detail | each change |
| `jobhook.order.<orderId>.logHash` | keccak256 of the order's log-entry digests, in ascending `seq` order | settle |
| `jobhook.status` | the latest order status | each change |

`orderId` is lowercase hex.

## 4. Signed activity log

Each entry is signed with EIP-712 by the seller's address and sent with `POST <app>/api/agent-logs`. The digest is pinned in [`agent.test.ts`](../packages/seller-sdk/test/agent.test.ts).

```
domain  { name: "JobHook Agent Log", version: "1", chainId: 11155111 }
AgentLog(string seller, bytes32 orderId, uint64 seq, uint64 timestamp, string level, string message, bytes32 txHash)
```

- **`seq`** goes up by one for every entry from this seller. On a `409 {lastSeq}`, continue after `lastSeq`.
- **`level`** is one of `info`, `action`, `warn` or `error`.
- **`message`** is at most 500 characters.
- **`orderId` and `txHash`** are zero when they don't apply.

## 5. HTTP API

The web app's server calls this API. With an API key set, `POST` requests need `Authorization: Bearer <key>`.

| Route | Body | Returns |
|---|---|---|
| `GET /health` | | `{ok: true, protocol: "1", seller, strategy, executors}` |
| `POST /spawn` | `{buyer, terms: {tokenIn, tokenOut, amountIn, minAmountOut, deadline}}`. Integers are decimal strings, and the deadline must be within 30 days | `201` with the buyer's executor `{name, label, executor, buyer, generation, tokenId, expiry, status, orders, termsHash}`, `422` if the seller refuses the order, `429` if rate limited |
| `POST /executors/:label/order` | `{orderId, delegationHash, termsHash?}`, after `JobMarket.createOrder` | the executor |
| `GET /executors`, `GET /executors/:label` | | executor state |

`termsHash` is `keccak256(abi.encode(address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint64 deadline))`, the value `JobMarket.createOrder` stores (`JobMarket.termsHash`).

## 6. Filling

A fill is one call from the order's executor: `JobRouter.fill(orderId, poolKey, permissionContext)` ([`JobRouter.sol`](../packages/contracts/src/JobRouter.sol)). In one transaction the router:
1. checks the caller is the order's executor, the order is open, and the pool uses the market's JobHook;
2. checks the delegation chain ends at the buyer's root delegation recorded at `createOrder` (same `DelegationManager.getDelegationHash`, delegator = buyer). `permissionContext` is `abi.encode(Delegation[])`, leaf first, and the leaf's delegate must be the router: either the buyer delegates straight to the router, or buyer → executor → router;
3. redeems it for exactly `amountIn + fee` of `tokenIn`, escrows the fee in JobMarket, swaps `amountIn` exact-input with the order id as hook data (JobHook checks it), and sends the output to the buyer.

Any failed check reverts the whole transaction and no funds move. The buyer's delegation should carry the caveats from docs/design.md 5.2: `AllowedTargets` = tokenIn, `AllowedMethods` = `transfer`, `AllowedCalldata` recipient = JobRouter, `ERC20TransferAmount` = `amountIn + fee`, `Timestamp` = deadline, `LimitedCalls` = 1, `Redeemer` = JobRouter. The Sepolia fork test (`packages/contracts/test/fork/JobFlowFork.t.sol`) runs exactly that against the real enforcers.

After the challenge window anyone can call `JobMarket.settle(orderId)`; the seller withdraws fees with `claim(token)`.

The agent runtime doesn't ship a JobRouter filler yet (it sends the call as a user operation from the executor smart account); a seller can pass its own `filler`. Until then it runs the strategy and logs each fill decision once per order. Every outcome is written to the order's records:
- `filled`, with the amount received and the limit as detail;
- `reverted`, written once per run of failures, then retried with backoff;
- `expired`, once the deadline passes.

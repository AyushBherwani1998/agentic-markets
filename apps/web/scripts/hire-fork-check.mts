// End-to-end check of the v2 hire flow on a local fork of Sepolia, against JobHook v2 (JobMarket,
// JobMarketEnforcer, AgentTokens, JobHook, JobSwapAdapter), the real DelegationManager and
// caveat enforcers, a real native ETH/USDC v4 venue pool, and fairfill.eth. Uses the web app's
// own delegation builder, terms hash and readers, and the Smart Accounts Kit.
//
//   anvil --fork-url https://sepolia.gateway.tenderly.co --port 8546   (then deploy v2 on it)
//   pnpm --filter web hire:fork-check
//
// Env: FORK_RPC (default http://127.0.0.1:8546) and the v2 addresses as NEXT_PUBLIC_JOB_MARKET,
// NEXT_PUBLIC_AGENT_TOKENS, NEXT_PUBLIC_JOB_HOOK, NEXT_PUBLIC_JOB_MARKET_ENFORCER,
// JOB_SWAP_ADAPTER (defaults: the shared fork deployment).
//
// Steps (the agent's /spawn is replaced by impersonating the seller on the fork):
//   0. fairfill.eth onboards on the v2 market if it hasn't: registerSeller (resolver and executor
//      registry from its v1 registration), AgentTokens.launch, addStake, listService;
//   1. a fresh Hybrid smart account (the buyer), deployed and funded with USDC;
//   2. fairfill.eth registers `hire-check-<id>.fairfill.eth` to an executor and grants the buyer
//      ROLE_UNREGISTER (what spawnExecutor does);
//   3. the buyer signs hireDelegation() (to the executor) with the kit, then approves the fee and
//      calls JobMarket.createOrder (USDC → native ETH, outcome Balance);
//   4. the attach route's checks pass;
//   5. the executor redeems the delegation: [USDC.approve(adapter), adapter.swapExactIn] on a real
//      Sepolia native ETH/USDC pool; the order is Filled and the buyer got ETH;
//   6. after the challenge window, settle: the fee buys the agent token (JobHook.stats).

import { contracts, ExecutionMode, Implementation, toMetaMaskSmartAccount } from "@metamask/smart-accounts-kit";
import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8546";
// The shared fork deployment; override with the env vars the web app reads.
process.env.NEXT_PUBLIC_JOB_MARKET ??= "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC";
process.env.NEXT_PUBLIC_AGENT_TOKENS ??= "0x41A0d68D83fe642a26f2355e1e9dF1D7302Fcf10";
process.env.NEXT_PUBLIC_JOB_HOOK ??= "0x02dDb4ea39d94B306512fa39Bf4F4eeD1d70E0c4";
process.env.NEXT_PUBLIC_JOB_MARKET_ENFORCER ??= "0x93FeD7e641e27C7B62ceef89cEee42ccf3be893f";
const ADAPTER = (process.env.JOB_SWAP_ADAPTER ?? "0x2939a3a240eC10eB5aBd8cf5d8EbaEF3A6EBDD62") as Address;

// After the env is set: contracts.ts reads it at import.
const C = await import("../src/lib/jobhook/contracts.ts");
const { readAgentToken } = await import("../src/lib/jobhook/agent-token.ts");
const { readOrderEvents } = await import("../src/lib/jobhook/activity.ts");
const { readBuyerOrders, readClaimable } = await import("../src/lib/jobhook/orders.ts");
const { readSellers } = await import("../src/lib/jobhook/sellers.ts");
const { TOKENS } = await import("../src/lib/bazaar.ts");
const { jobhookContracts: J, jobMarketAbi, ORDER_STATUS, OUTCOME } = C;

const SELLER = "fairfill.eth";
const SELLER_ACCOUNT: Address = "0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD";
const AGENT_ID = 11844n;
const V1_MARKET: Address = "0xCeAc7edA33e14A9843522d375026AF7F3edA26d4";
const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const DELEGATION_MANAGER: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
const FEE = 100_000n; // 0.10 USDC per job
const ROLE_UNREGISTER = 1n << 12n;
/** A real Sepolia venue: hookless native ETH / USDC, 0.01%, tick spacing 1 (the deepest one). */
const VENUE = { currency0: zeroAddress, currency1: USDC, fee: 100, tickSpacing: 1, hooks: zeroAddress } as const;

const transport = http(RPC, { timeout: 180_000 });
const client = createPublicClient({ chain: sepolia, transport });
const test = createTestClient({ chain: sepolia, transport, mode: "anvil" });
const step = (s: string) => console.log(`→ ${s}`);
const check = (name: string, ok: boolean) => {
  console.log(`  ${ok ? "✓" : "✗"} ${name}`);
  if (!ok) throw new Error(`check failed: ${name}`);
};

const v1Abi = parseAbi([
  "function getSeller(uint256 agentId) view returns ((address account, uint16 feeBps, bool listed, bool delisted, uint64 exitAt, uint128 bond, uint32 settledJobs, uint32 disputesLost, uint32 activeOrders, address resolver, address executorRegistry, string label))",
]);
const marketAdminAbi = parseAbi([
  "function registerSeller(uint256 agentId, string label, address resolver, address executorRegistry)",
  "function addStake(uint128 amount)",
  "function listService(uint128 fee)",
  "function config() view returns (uint128 minBond, uint128 disputeBond, uint128 maxFee, uint128 minStake, uint16 slashStakeBps, uint32 settleGrace, uint32 windowNew, uint32 windowTrusted, uint32 trustedAfter, uint32 disputeTimeout, uint32 exitDelay)",
]);
const launchAbi = parseAbi(["function launch(uint256 agentId, string name, string symbol) returns (address)"]);
const registryAbi = parseAbi([
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function grantRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
]);
const adapterAbi = parseAbi([
  "function swapExactIn((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool zeroForOne, uint128 amountIn, uint128 minAmountOut, bytes hookData) returns (uint256)",
]);

/** Sends a call as `from` (impersonated on the fork) and waits for success. */
async function sendAs(from: Address, to: Address, data: Hex) {
  await test.impersonateAccount({ address: from });
  await test.setBalance({ address: from, value: 10n ** 18n });
  const wallet = createWalletClient({ chain: sepolia, transport, account: from });
  const hash = await wallet.sendTransaction({ to, data, chain: sepolia, account: from });
  const receipt = await client.waitForTransactionReceipt({ hash });
  await test.stopImpersonatingAccount({ address: from });
  if (receipt.status !== "success") throw new Error(`${to} call from ${from} reverted (${hash})`);
  return receipt;
}

/** Circle USDC (FiatToken v2.2) keeps balances in slot 9. */
async function setUsdc(account: Address, amount: bigint) {
  const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [account, 9n]));
  await test.setStorageAt({ address: USDC, index: slot, value: toHex(amount, { size: 32 }) });
}

const approve = (spender: Address, amount: bigint) => encodeFunctionData({ abi: C.erc20Abi, functionName: "approve", args: [spender, amount] });

async function onboardSeller() {
  const market = { address: J.jobMarket, abi: jobMarketAbi } as const;
  const [registered] = await client.readContract({ ...market, functionName: "sellerOf", args: [SELLER_ACCOUNT] });
  if (!registered) {
    const v1 = await client.readContract({ address: V1_MARKET, abi: v1Abi, functionName: "getSeller", args: [AGENT_ID] });
    console.log(`  registerSeller(${AGENT_ID}, ${v1.label}, resolver ${v1.resolver}, registry ${v1.executorRegistry})`);
    const cfg = await client.readContract({ address: J.jobMarket, abi: marketAdminAbi, functionName: "config" });
    await setUsdc(SELLER_ACCOUNT, 1_000_000_000n);
    await sendAs(SELLER_ACCOUNT, USDC, approve(J.jobMarket, cfg[0]));
    await sendAs(
      SELLER_ACCOUNT,
      J.jobMarket,
      encodeFunctionData({ abi: marketAdminAbi, functionName: "registerSeller", args: [AGENT_ID, v1.label, v1.resolver, v1.executorRegistry] }),
    );
  }
  let token = await client.readContract({ address: J.agentTokens, abi: C.agentTokensAbi, functionName: "tokenOf", args: [AGENT_ID] });
  if (isAddressEqual(token, zeroAddress)) {
    console.log("  AgentTokens.launch(FairFill, FAIR)");
    await sendAs(SELLER_ACCOUNT, J.agentTokens, encodeFunctionData({ abi: launchAbi, functionName: "launch", args: [AGENT_ID, "FairFill Agent", "FAIR"] }));
    token = await client.readContract({ address: J.agentTokens, abi: C.agentTokensAbi, functionName: "tokenOf", args: [AGENT_ID] });
  }
  const seller = await client.readContract({ ...market, functionName: "getSeller", args: [AGENT_ID] });
  const cfg = await client.readContract({ address: J.jobMarket, abi: marketAdminAbi, functionName: "config" });
  if (seller.stake < cfg[3]) {
    const add = cfg[3] - seller.stake;
    console.log(`  addStake(${add / 10n ** 18n} FAIR)`);
    await sendAs(SELLER_ACCOUNT, token, approve(J.jobMarket, add));
    await sendAs(SELLER_ACCOUNT, J.jobMarket, encodeFunctionData({ abi: marketAdminAbi, functionName: "addStake", args: [add] }));
  }
  if (!seller.listed || seller.fee !== FEE) {
    console.log(`  listService(${FEE})`);
    await sendAs(SELLER_ACCOUNT, J.jobMarket, encodeFunctionData({ abi: marketAdminAbi, functionName: "listService", args: [FEE] }));
  }
  return seller.executorRegistry;
}

async function main() {
  if ((await client.getChainId()) !== sepolia.id) throw new Error(`${RPC} isn't a Sepolia fork`);
  C.requireDeployed("jobMarket", "agentTokens", "jobHook", "jobMarketEnforcer");

  step(`seller: ${SELLER} on the v2 market (registers, launches, stakes and lists if needed)`);
  const executorRegistry = await onboardSeller();
  const quote = await C.readSellerQuote(client, SELLER);
  console.log(`  agentId ${quote.agentId}, active ${quote.active}, fee ${quote.fee} (USDC units)`);
  check("seller is active", quote.active);
  const listed = await readSellers(client);
  check("readSellers lists it with the v2 struct", listed.some((s) => s.agentId === AGENT_ID && s.fee === FEE && s.stake > 0n));
  const tokenBefore = await readAgentToken(client, AGENT_ID);
  check("agent token launched with a pool price", Boolean(tokenBefore && tokenBefore.priceUsdc > 0));
  console.log(`  $${tokenBefore!.symbol} at ${tokenBefore!.priceUsdc} USDC, market cap ${tokenBefore!.marketCapUsdc.toFixed(0)} USDC`);

  step("buyer: a fresh Hybrid smart account, deployed and funded with 50 USDC");
  const owner = privateKeyToAccount(generatePrivateKey());
  const buyer = await toMetaMaskSmartAccount({
    client,
    implementation: Implementation.Hybrid,
    deployParams: [owner.address, [], [], []],
    deploySalt: "0x",
    signer: { account: owner },
  });
  const { factory, factoryData } = await buyer.getFactoryArgs();
  await sendAs(owner.address, factory!, factoryData!);
  await setUsdc(buyer.address, 50_000_000n);

  const label = `hire-check-${Date.now().toString(36)}`; // unique per run: the fork keeps state
  step(`spawn (mocked): register ${label}.${SELLER} to a new executor; grant the buyer the kill switch`);
  const executor = privateKeyToAccount(generatePrivateKey()).address;
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
  await sendAs(
    SELLER_ACCOUNT,
    executorRegistry,
    encodeFunctionData({ abi: registryAbi, functionName: "register", args: [label, executor, zeroAddress, zeroAddress, 0n, expiry] }),
  );
  const labelId = BigInt(keccak256(toHex(label)));
  const firstId = await client.readContract({ address: executorRegistry, abi: registryAbi, functionName: "getTokenId", args: [labelId] });
  await sendAs(
    SELLER_ACCOUNT,
    executorRegistry,
    encodeFunctionData({ abi: registryAbi, functionName: "grantRoles", args: [firstId, ROLE_UNREGISTER, buyer.address] }),
  );
  const tokenId = await client.readContract({ address: executorRegistry, abi: registryAbi, functionName: "getTokenId", args: [labelId] });

  step("terms: 5 USDC for native ETH on the venue's spot price minus 10%, outcome Balance, 1 hour");
  const amountIn = 5_000_000n;
  const [sqrtP] = await client.readContract({ address: C.SEPOLIA.STATE_VIEW, abi: C.stateViewAbi, functionName: "getSlot0", args: [keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [VENUE.currency0, VENUE.currency1, VENUE.fee, VENUE.tickSpacing, VENUE.hooks]))] });
  // currency0 = ETH, currency1 = USDC: raw price = USDC units per wei = sqrtP² / 2^192.
  const spotOut = (amountIn << 192n) / (sqrtP * sqrtP);
  const minAmountOut = (spotOut * 90n) / 100n;
  const deadline = (await client.getBlock()).timestamp + 3600n;
  const terms = { outcome: OUTCOME.Balance, tokenIn: USDC, tokenOut: zeroAddress, amountIn, minAmountOut, deadline } as const;
  const agentTermsHash = C.termsHash(terms); // what the agent returns from /spawn
  const onChainHash = await client.readContract({
    address: J.jobMarket,
    abi: jobMarketAbi,
    functionName: "termsHash",
    args: [terms.outcome, terms.tokenIn, terms.tokenOut, terms.amountIn, terms.minAmountOut, terms.deadline],
  });
  check("web termsHash (with outcome) = JobMarket.termsHash", agentTermsHash === onChainHash);
  console.log(`  min ${minAmountOut} wei for ${amountIn} USDC units`);

  step("sign: the web app's hireDelegation (buyer → executor), signed by the smart account through the kit");
  const unsigned = C.hireDelegation({ buyer: buyer.address, executor, terms, salt: toHex(crypto.getRandomValues(new Uint8Array(32))) });
  const { delegate, delegator, authority, caveats, salt } = unsigned;
  const signature = await buyer.signDelegation({ delegation: { delegate, delegator, authority, caveats, salt } });
  const delegation = { ...unsigned, signature };
  const delegationHash = hashDelegation(delegation);
  console.log(`  ${caveats.length} caveats: ${caveats.map((c) => c.enforcer.slice(0, 8)).join(", ")}`);

  step("order: the buyer's account approves the fee and calls createOrder (the web app batches these in one userOp)");
  await sendAs(buyer.address, USDC, approve(J.jobMarket, quote.fee));
  const receipt = await sendAs(
    buyer.address,
    J.jobMarket,
    encodeFunctionData({
      abi: jobMarketAbi,
      functionName: "createOrder",
      args: [{ agentId: quote.agentId, executor, executorTokenId: tokenId, ...terms, delegationHash, maxFee: quote.fee }],
    }),
  );
  const created = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderCreated", logs: receipt.logs })[0];
  const orderId = created.args.orderId;
  console.log(`  order ${orderId}, fee escrowed ${created.args.fee}`);

  step("attach checks (as /api/hire/attach)");
  const order = await client.readContract({ address: J.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  const recorded = await client.readContract({ address: J.jobMarket, abi: jobMarketAbi, functionName: "orderOf", args: [buyer.address, delegationHash] });
  check("order is Open", ORDER_STATUS[order.status] === "Open");
  check("delegation hash recorded", order.delegationHash === delegationHash);
  check("orderOf(buyer, delegationHash) = orderId", recorded === orderId);
  check("delegation from the order's buyer", isAddressEqual(delegation.delegator, order.buyer));
  check("delegation to the order's executor", isAddressEqual(delegation.delegate, order.executor));
  check("JobMarketEnforcer caveat present", C.hasMarketCaveat(delegation));
  check("termsHash matches the agent's", order.termsHash === agentTermsHash);
  check("JSON round trip keeps the hash", hashDelegation(JSON.parse(JSON.stringify(delegation))) === delegationHash);

  step("execute: the executor redeems [USDC.approve(adapter), adapter.swapExactIn] on the ETH/USDC venue");
  const ethBefore = await client.getBalance({ address: buyer.address });
  const usdcBefore = await client.readContract({ address: USDC, abi: C.erc20Abi, functionName: "balanceOf", args: [buyer.address] });
  const redeem = contracts.DelegationManager.encode.redeemDelegations({
    delegations: [[delegation]],
    modes: [ExecutionMode.BatchDefault],
    executions: [
      [
        { target: USDC, value: 0n, callData: approve(ADAPTER, amountIn) },
        {
          target: ADAPTER,
          value: 0n,
          callData: encodeFunctionData({ abi: adapterAbi, functionName: "swapExactIn", args: [VENUE, false, amountIn, minAmountOut, "0x"] }),
        },
      ],
    ],
  });
  await sendAs(executor, DELEGATION_MANAGER, redeem);
  const filled = await client.readContract({ address: J.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  const ethGained = (await client.getBalance({ address: buyer.address })) - ethBefore;
  const usdcSpent = usdcBefore - (await client.readContract({ address: USDC, abi: C.erc20Abi, functionName: "balanceOf", args: [buyer.address] }));
  console.log(`  buyer spent ${usdcSpent} USDC units, received ${ethGained} wei (min ${minAmountOut}); measured ${filled.amountOut}`);
  check("order is Filled", ORDER_STATUS[filled.status] === "Filled");
  check("spent exactly amountIn", usdcSpent === amountIn);
  check("received at least minAmountOut in native ETH", ethGained >= minAmountOut && filled.amountOut === ethGained);

  step("settle: after the challenge window, the fee buys the agent token through JobHook");
  const statsBefore = await client.readContract({ address: J.jobHook, abi: C.jobHookAbi, functionName: "stats", args: [AGENT_ID] });
  const now = (await client.getBlock()).timestamp;
  await test.increaseTime({ seconds: Number(filled.challengeEnds - now) + 1 });
  await test.mine({ blocks: 1 });
  const settleReceipt = await sendAs(owner.address, J.jobMarket, encodeFunctionData({ abi: jobMarketAbi, functionName: "settle", args: [orderId] }));
  const statsAfter = await client.readContract({ address: J.jobHook, abi: C.jobHookAbi, functionName: "stats", args: [AGENT_ID] });
  const rev = parseEventLogs({ abi: C.jobHookAbi, eventName: "RevenueSwap", logs: settleReceipt.logs })[0];
  check("RevenueSwap in the settle tx", Boolean(rev) && rev.args.orderId === orderId);
  check("JobHook.stats.revenueSwaps + 1", statsAfter[3] === statsBefore[3] + 1n);
  check("JobHook.stats.revenueUsdc + fee", statsAfter[0] - statsBefore[0] === quote.fee);
  check("30% of the bought tokens burned", rev.args.burned * 10n === rev.args.tokensOut * 3n || rev.args.burned === (rev.args.tokensOut * 3000n) / 10000n);

  step("web readers on the result");
  const settled = (await readBuyerOrders(client, buyer.address)).find((o) => o.orderId === orderId);
  check("readBuyerOrders: Settled, outcome 0, native ETH out", settled?.status === "Settled" && settled.outcome === 0 && settled.tokenOut === TOKENS.ETH);
  const tokenAfter = await readAgentToken(client, AGENT_ID);
  console.log(`  $${tokenAfter!.symbol}: revenue ${tokenAfter!.revenueUsdc} USDC units over ${tokenAfter!.revenueSwaps} jobs, burned ${tokenAfter!.tokensBurned}, P/R ${tokenAfter!.priceToRevenue?.toFixed(0)}`);
  const events = await readOrderEvents(client, orderId, receipt.blockNumber, {
    tokenIn: TOKENS.USDC,
    tokenOut: TOKENS.ETH,
    outcome: 0,
    seller: SELLER,
    tokenSymbol: tokenAfter!.symbol,
  });
  for (const e of events) console.log(`  [${e.kind}] ${e.text}`);
  check("timeline: created, filled, settled", events.map((e) => e.kind).join(",") === "created,filled,settled");
  check("claimable is zero (nothing refunded)", (await readClaimable(client, buyer.address)) === 0n);
  console.log("\nv2 hire flow OK on the Sepolia fork.");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

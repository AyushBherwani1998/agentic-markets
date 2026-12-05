// End-to-end check of the hire flow on a local fork of Sepolia, against the
// deployed JobMarket, JobRouter, JobHook, job pool, DelegationManager and
// fairfill.eth. Uses the web app's own delegation builder and the Smart
// Accounts Kit, then fills through JobRouter like the agent will.
//
//   anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --port 8545
//   node scripts/hire-fork-check.mts            (from apps/web; FORK_RPC to override)
//
// Steps (the agent's /spawn is replaced by impersonating the seller on the fork):
//   1. a fresh Hybrid smart account (the buyer), deployed and funded with USDC;
//   2. fairfill.eth registers `hire-check-<id>.fairfill.eth` to an executor and grants the buyer
//      ROLE_UNREGISTER (what spawnExecutor does);
//   3. the buyer signs orderDelegation() with the kit, and calls JobMarket.createOrder;
//   4. the attach route's checks pass against getOrder;
//   5. the executor calls JobRouter.fill with the signed delegation; the buyer gets WETH.

import { Implementation, toMetaMaskSmartAccount } from "@metamask/smart-accounts-kit";
import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEventLogs,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { jobhookContracts, jobMarketAbi, ORDER_STATUS, orderDelegation, readSellerQuote } from "../src/lib/jobhook/contracts.ts";
import { quoteJobPool } from "../../../packages/seller-sdk/src/agent/pricefeed.ts";
import { buildFillCall } from "../../../packages/seller-sdk/src/agent/filler.ts";

const RPC = process.env.FORK_RPC ?? "http://localhost:8545";
const SELLER = "fairfill.eth";
const SELLER_ACCOUNT: Address = "0xaDe0060d3777B213B79Ab886eedbC4b2c32780eD";
const EXECUTOR_REGISTRY: Address = "0x9f6776F7E5b28724f0E82d4673Fe633ae8Acf4C8";
const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const WETH: Address = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const ROLE_UNREGISTER = 1n << 12n;

const transport = http(RPC, { timeout: 180_000 });
const client = createPublicClient({ chain: sepolia, transport });
const test = createTestClient({ chain: sepolia, transport, mode: "anvil" });
const step = (s: string) => console.log(`→ ${s}`);

const registryAbi = parseAbi([
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function grantRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const routerAbi = parseAbi([
  "function fill(bytes32 orderId, (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bytes permissionContext) returns (uint256)",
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

async function main() {
  if ((await client.getChainId()) !== sepolia.id) throw new Error(`${RPC} isn't a Sepolia fork`);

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
  // Circle USDC (FiatToken v2.2) keeps balances in slot 9.
  const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [buyer.address, 9n]));
  await test.setStorageAt({ address: USDC, index: slot, value: toHex(50_000_000n, { size: 32 }) });

  const label = `hire-check-${Date.now().toString(36)}`; // unique per run: the fork keeps state
  step(`seller: register ${label}.fairfill.eth to the executor and grant the buyer the kill switch`);
  const executor = privateKeyToAccount(generatePrivateKey()).address;
  const { encodeFunctionData } = await import("viem");
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
  await sendAs(SELLER_ACCOUNT, EXECUTOR_REGISTRY, encodeFunctionData({ abi: registryAbi, functionName: "register", args: [label, executor, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", 0n, expiry] }));
  const labelId = BigInt(keccak256(toHex(label)));
  const firstId = await client.readContract({ address: EXECUTOR_REGISTRY, abi: registryAbi, functionName: "getTokenId", args: [labelId] });
  await sendAs(SELLER_ACCOUNT, EXECUTOR_REGISTRY, encodeFunctionData({ abi: registryAbi, functionName: "grantRoles", args: [firstId, ROLE_UNREGISTER, buyer.address] }));
  const tokenId = await client.readContract({ address: EXECUTOR_REGISTRY, abi: registryAbi, functionName: "getTokenId", args: [labelId] });

  step("order: 5 USDC for WETH at the pool price minus 3%, deadline in 1 hour");
  const amountIn = 5_000_000n;
  const minAmountOut = (amountIn * 10n ** 12n * 97n) / (1329n * 100n); // 1,329 USDC/ETH pool, 3% margin
  const deadline = BigInt((await client.getBlock()).timestamp + 3600n);
  const quote = await readSellerQuote(client, SELLER, amountIn);
  console.log(`  ${SELLER}: agentId ${quote.agentId}, active ${quote.active}, fee ${quote.fee}`);

  step("sign: the web app's orderDelegation, signed by the smart account through the kit");
  const unsigned = orderDelegation({ buyer: buyer.address, token: USDC, amount: amountIn + quote.fee, deadline, salt: toHex(crypto.getRandomValues(new Uint8Array(32))) });
  const { delegate, delegator, authority, caveats, salt } = unsigned;
  const signature = await buyer.signDelegation({ delegation: { delegate, delegator, authority, caveats, salt } });
  const delegation = { ...unsigned, signature };
  const delegationHash = hashDelegation(delegation);

  step("createOrder: sent by the buyer's smart account");
  const receipt = await sendAs(buyer.address, jobhookContracts.jobMarket, encodeFunctionData({
    abi: jobMarketAbi,
    functionName: "createOrder",
    args: [{ agentId: quote.agentId, executor, executorTokenId: tokenId, tokenIn: USDC, tokenOut: WETH, amountIn, minAmountOut, deadline, delegationHash, maxFee: quote.fee }],
  }));
  const created = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderCreated", logs: receipt.logs })[0];
  const orderId = created.args.orderId;
  console.log(`  order ${orderId}`);

  step("attach checks (as /api/hire/attach)");
  const order = await client.readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  const checks: [string, boolean][] = [
    ["order is Open", ORDER_STATUS[order.status] === "Open"],
    ["delegation hash recorded", order.delegationHash === delegationHash],
    ["delegation from the order's buyer", isAddressEqual(delegation.delegator, order.buyer)],
    ["delegation to JobRouter", isAddressEqual(delegation.delegate, jobhookContracts.jobRouter)],
    ["executor as spawned", isAddressEqual(order.executor, executor)],
    ["JSON round trip keeps the hash", hashDelegation(JSON.parse(JSON.stringify(delegation))) === delegationHash],
  ];
  for (const [name, ok] of checks) {
    console.log(`  ${ok ? "✓" : "✗"} ${name}`);
    if (!ok) throw new Error(`attach check failed: ${name}`);
  }

  step("price feed: the agent's job-pool quote just before the fill");
  const quoted = await quoteJobPool(client, { tokenIn: USDC, tokenOut: WETH, amountIn });
  console.log(`  quote ${quoted?.amountOut} WETH wei for ${amountIn} USDC units`);

  step("fill: the executor calls JobRouter.fill with the signed delegation");
  const before = await client.readContract({ address: WETH, abi: erc20, functionName: "balanceOf", args: [buyer.address] });
  // The agent's own call (seller-sdk buildFillCall): job pool key + the stored delegation.
  const call = buildFillCall(
    {
      orderId, buyer: buyer.address, executor, executorName: `${label}.fairfill.eth`, label, executorSalt: "0x",
      delegation, terms: { tokenIn: USDC, tokenOut: WETH, amountIn, minAmountOut, deadline }, termsHash: order.termsHash, attachedAt: 0,
    },
    jobhookContracts.jobRouter,
  );
  await sendAs(executor, call.to, call.data);
  const after = await client.readContract({ address: WETH, abi: erc20, functionName: "balanceOf", args: [buyer.address] });
  const filled = await client.readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  console.log(`  buyer received ${after - before} WETH wei (limit ${minAmountOut}); order ${ORDER_STATUS[filled.status]}`);
  if (ORDER_STATUS[filled.status] !== "Filled" || after - before < minAmountOut) throw new Error("fill didn't complete");
  const diff = quoted ? (after - before) - quoted.amountOut : null;
  console.log(`  price feed vs actual: ${diff === 0n ? "exact" : `off by ${diff} wei`}`);
  if (diff === null || diff < -1n || diff > 1n) throw new Error("the price feed's quote doesn't match the fill");
  console.log("\nHire flow OK on the Sepolia fork.");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type AcceptContext, type Market, type Order } from "@jobhook/seller-sdk/agent";
import { decodeFunctionData, getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { bestYield, pickVault, readVaults, type VaultInfo } from "../src/strategy.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const OTHER: Address = "0x00000000000000000000000000000000000000c4";
const A: Address = "0xB4e8e64D6f640BC4EaFd8043b9a1475d36A4f458";
const B: Address = "0xf1722Fa1A2440a079282708e105880C788c15B89";
const C: Address = "0x00000000000000000000000000000000000000c3";
const ENFORCER: Address = "0x93FeD7e641e27C7B62ceef89cEee42ccf3be893f";
const BUYER: Address = "0x00000000000000000000000000000000000000b1";

const vaultA: VaultInfo = { vault: A, name: "Demo Vault A", asset: USDC, apyBps: 450 };
const vaultB: VaultInfo = { vault: B, name: "Demo Vault B", asset: USDC, apyBps: 610 };
const vaultC: VaultInfo = { vault: C, name: "Other Vault", asset: OTHER, apyBps: 9_000 };

const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: BUYER,
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.yield-agent.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: { outcome: 1, tokenIn: USDC, tokenOut: USDC, amountIn: 100_000_000n, minAmountOut: 99_999_999n, deadline: 10_000n },
} as const satisfies Order;

/** A chain with JobMarketEnforcer listing `list`, each vault answering from `infos`, and USDC's symbol/decimals. */
function fakeChain(list: Address[], infos: VaultInfo[]) {
  return {
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (functionName === "vaults") return list;
      if (functionName === "symbol") return "USDC";
      if (functionName === "decimals") return 6;
      const v = infos.find((x) => x.vault === address);
      if (!v) throw new Error("no contract");
      if (functionName === "name") return v.name;
      if (functionName === "asset") return v.asset;
      if (functionName === "apyBps") return v.apyBps;
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
}

test("pickVault: the highest rate for the order's asset; other assets don't count", () => {
  assert.deepEqual(pickVault([vaultA, vaultB, vaultC], USDC), { best: vaultB, next: vaultA });
  assert.deepEqual(pickVault([vaultA], USDC), { best: vaultA, next: undefined });
  assert.equal(pickVault([vaultC], USDC), null);
  assert.equal(pickVault([vaultA, { ...vaultB, apyBps: 450 }], USDC)?.best, vaultA, "a tie keeps the first listed");
});

test("readVaults: the enforcer's vaults() list, skipping vaults that don't answer", async () => {
  const client = fakeChain([A, B, "0x00000000000000000000000000000000000000dd"], [vaultA, vaultB]);
  assert.deepEqual(await readVaults(client, { jobMarketEnforcer: ENFORCER }), [vaultA, vaultB]);
  // No enforcer configured: the JOBHOOK_VAULTS list.
  assert.deepEqual(await readVaults(client, { demoVaults: [B] }), [vaultB]);
});

test("decide: deposits amountIn into the best vault for the buyer, and says why in the log", async () => {
  const market = { publicClient: fakeChain([A, B], [vaultA, vaultB]), contracts: { jobMarketEnforcer: ENFORCER }, now: 0n, secondsLeft: 1_000n } as unknown as Market;
  const d = normalizeDecision(await bestYield().decide(order, market));
  assert.ok(d.fill);
  assert.equal(d.note, "Demo Vault B 6.10% vs Demo Vault A 4.50%: depositing 100 USDC");
  assert.equal(d.calls.length, 2);
  const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
  const vault = parseAbi(["function deposit(uint256 assets, address receiver)"]);
  assert.equal(d.calls[0].target, USDC);
  assert.deepEqual(decodeFunctionData({ abi: erc20, data: d.calls[0].callData }).args, [getAddress(B), 100_000_000n]);
  assert.equal(d.calls[1].target, B);
  assert.deepEqual(decodeFunctionData({ abi: vault, data: d.calls[1].callData }).args, [100_000_000n, getAddress(BUYER)]);
});

test("yield only: takes outcome 1, and refuses orders a deposit can't serve", async () => {
  const s = bestYield({ vaults: async () => [vaultA, vaultB] });
  assert.deepEqual(s.outcomes, [1], "the runtime refuses outcome 0 at spawn and attach");
  assert.deepEqual(s.services, ["yield"]);
  const ctx = { now: 1_000n, publicClient: {}, sellerName: "yield-agent.eth", contracts: {} } as unknown as AcceptContext;
  const accept = (t: Partial<Order["terms"]>) => s.accept!({ buyer: BUYER, terms: { ...order.terms, ...t } }, ctx);
  assert.equal(await accept({}), undefined);
  assert.match(String(await accept({ deadline: 1_060n })), /120s/);
  assert.match(String(await accept({ tokenIn: OTHER })), /doesn't swap/);
  assert.match(String(await accept({ minAmountOut: 100_000_001n })), /above amountIn/);
  assert.match(String(await accept({ tokenIn: OTHER, tokenOut: OTHER })), /no approved vault/);
});

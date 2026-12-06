import assert from "node:assert/strict";
import { test } from "node:test";
import { zeroAddress, type Address, type PublicClient } from "viem";
import type { PoolKey } from "../src/agent/calls.ts";
import { bestRoutePriceFeed, bestSwapRoute, parsePoolList, poolId, SEPOLIA_SWAP_CANDIDATES, sortedPoolKey } from "../src/agent/venues.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const WETH: Address = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const QUOTER: Address = "0x61b3f2011a92d183c7dbadbda940a7555ccf9227";

type QuoteArgs = { address: Address; functionName: string; args: [{ poolKey: PoolKey; zeroForOne: boolean; exactAmount: bigint; hookData: string }] };

/** A V4Quoter whose answer per pool fee is `outs[fee]` (a string: the quote reverts with it). */
function fakeQuoter(outs: Record<number, bigint | string>) {
  const calls: QuoteArgs[] = [];
  const client = {
    simulateContract: async (a: QuoteArgs) => {
      calls.push(a);
      const out = outs[a.args[0].poolKey.fee];
      if (out === undefined || typeof out === "string") throw Object.assign(new Error(String(out ?? "PoolNotInitialized")), { shortMessage: String(out ?? "PoolNotInitialized") });
      return { result: [out, 100_000n] };
    },
  } as unknown as PublicClient;
  return { client, calls };
}

test("bestSwapRoute: quotes every candidate for the pair and picks the best output", async () => {
  // Sepolia's old native pools quote ~0.0021 ETH per 100 USDC; the Chainlink-priced venue pool ~0.07.
  const { client, calls } = fakeQuoter({ 100: 2_138_019n, 500: 2_133_745n, 3000: 2_125_176n, 10000: "NotEnoughLiquidity", 1500: 70_094_960n });
  const route = await bestSwapRoute(client, { tokenIn: USDC, tokenOut: zeroAddress, amountIn: 100_000_000n });
  assert.ok(route);
  assert.equal(route.poolKey.fee, 1500);
  assert.equal(route.poolKey.tickSpacing, 30);
  assert.equal(route.zeroForOne, false, "USDC is currency1 against native ETH");
  assert.equal(route.amountOut, 70_094_960n);
  assert.deepEqual(route.quotes.map((q) => q.poolKey.fee), [1500, 100, 500, 3000], "best first");
  assert.deepEqual(route.skipped.map((s) => [s.poolKey.fee, s.reason]), [[10000, "NotEnoughLiquidity"]]);
  // Only the five native ETH/USDC pools match this pair, quoted on the V4Quoter with the exact input.
  assert.equal(calls.length, 5);
  assert.ok(calls.every((c) => c.address === QUOTER && c.functionName === "quoteExactInputSingle" && c.args[0].exactAmount === 100_000_000n && c.args[0].hookData === "0x"));
});

test("bestSwapRoute: WETH out uses the USDC/WETH pools (zeroForOne), and extra candidates count", async () => {
  const extra = sortedPoolKey(WETH, USDC, 2500, 50);
  const { client, calls } = fakeQuoter({ 3000: 1_759_235n, 10000: 7_554n, 2500: 2_000_000n });
  const route = await bestSwapRoute(client, { tokenIn: USDC, tokenOut: WETH, amountIn: 100_000_000n }, { extraCandidates: [extra, extra] });
  assert.equal(route?.poolKey.fee, 2500);
  assert.equal(route?.zeroForOne, true, "USDC (0x1c…) sorts before WETH (0xfF…)");
  assert.equal(calls.length, 3, "duplicates quoted once");
});

test("bestSwapRoute: null when nothing quotes; zero quotes are skipped", async () => {
  const { client } = fakeQuoter({ 100: 0n });
  assert.equal(await bestSwapRoute(client, { tokenIn: USDC, tokenOut: zeroAddress, amountIn: 1n }), null);
  assert.equal(await bestSwapRoute(client, { tokenIn: USDC, tokenOut: "0x00000000000000000000000000000000000000c4", amountIn: 1n }), null);
});

test("bestRoutePriceFeed: the best quote for swap orders, null for vault orders", async () => {
  const { client } = fakeQuoter({ 500: 42n });
  const feed = bestRoutePriceFeed();
  const base = { tokenIn: USDC, tokenOut: zeroAddress, amountIn: 1n, minAmountOut: 0n, deadline: 1n };
  assert.equal(await feed({ ...base, outcome: 0 }, client), 42n);
  assert.equal(await feed({ ...base, outcome: 1, tokenOut: USDC }, client), null);
});

test("candidates: Sepolia's hookless pools, sorted; parsePoolList reads extra ones from config", () => {
  for (const k of SEPOLIA_SWAP_CANDIDATES) {
    assert.ok(k.currency0.toLowerCase() < k.currency1.toLowerCase());
    assert.equal(k.hooks, zeroAddress);
  }
  assert.ok(SEPOLIA_SWAP_CANDIDATES.some((k) => k.currency0 === zeroAddress && k.fee === 1500 && k.tickSpacing === 30), "the CreateEthPool venue pool");
  const [k] = parsePoolList(` ${USDC}:${zeroAddress}:2500:50 ; `);
  assert.deepEqual(k, { currency0: zeroAddress, currency1: USDC, fee: 2500, tickSpacing: 50, hooks: zeroAddress });
  assert.deepEqual(parsePoolList(""), []);
  assert.throws(() => parsePoolList("0x1:0x2:3:4"), /bad pool/);
  // PoolId = keccak256(abi.encode(PoolKey)).
  assert.equal(poolId(k).length, 66);
});

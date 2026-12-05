import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicClient } from "viem";
import { jobPoolKey, jobPoolPriceFeed, poolId, Q96, quoteExactInput, swapFeePips } from "../src/agent/pricefeed.ts";

const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
// Live job pool state on Sepolia (2026-12-06): 1,329 USDC/ETH.
const P = 2173287055492928486639736593490163n;
const L = 24478504436087n;

/** Independent check: constant product on the band's virtual reserves x = L·Q96/P, y = L·P/Q96. */
function constantProduct(amountIn: bigint, zeroForOne: boolean, feePips: bigint) {
  const a = (amountIn * (1_000_000n - feePips)) / 1_000_000n;
  const x = (L * Q96) / P;
  const y = (L * P) / Q96;
  return zeroForOne ? y - (x * y) / (x + a) : x - (x * y) / (y + a);
}

test("job pool key sorts currencies and hashes to the deployed pool id", () => {
  const k = jobPoolKey(WETH, USDC);
  assert.equal(k.currency0, USDC);
  assert.equal(k.fee, 3000);
  assert.equal(k.tickSpacing, 60);
  assert.equal(poolId(k), "0x0ddc43169833dd34518520a92154dd854f91465888e2f35dc21babd0b8577826");
});

test("swap fee: LP fee alone, or protocol fee first then LP fee on the rest", () => {
  assert.equal(swapFeePips(0, 3000, true), 3000n);
  assert.equal(swapFeePips(100, 3000, true), 100n + 3000n - 0n); // 100·3000/1e6 rounds to 0
  assert.equal(swapFeePips(100 << 12, 3000, false), 3100n);
  assert.equal(swapFeePips(100 << 12, 3000, true), 3000n); // the other direction's protocol fee
});

test("USDC → WETH matches the real fill on a Sepolia fork (apps/web scripts/hire-fork-check.mts)", () => {
  assert.equal(quoteExactInput({ sqrtPriceX96: P, liquidity: L, amountIn: 5_000_000n, zeroForOne: true, feePips: 3000n }), 3730103390324923n);
});

test("both directions agree with constant product on virtual reserves (within rounding)", () => {
  for (const [amountIn, zeroForOne] of [[2_000_000n, true], [150_000_000n, true], [10n ** 15n, false], [5n * 10n ** 16n, false]] as const) {
    const q = quoteExactInput({ sqrtPriceX96: P, liquidity: L, amountIn, zeroForOne, feePips: 3000n });
    const ref = constantProduct(amountIn, zeroForOne, 3000n);
    const tolerance = ref / 10n ** 9n + 2n; // virtual reserves round; v4 math rounds against the swapper
    assert.ok(q <= ref + tolerance && q >= ref - tolerance, `${amountIn} ${zeroForOne}: ${q} vs ${ref}`);
  }
});

test("bigger orders get a worse price (impact) and the fee only lowers output", () => {
  const per = (amountIn: bigint) => (quoteExactInput({ sqrtPriceX96: P, liquidity: L, amountIn, zeroForOne: true, feePips: 3000n }) * 10n ** 6n) / amountIn;
  assert.ok(per(100_000_000n) < per(1_000_000n));
  const noFee = quoteExactInput({ sqrtPriceX96: P, liquidity: L, amountIn: 1_000_000n, zeroForOne: true, feePips: 0n });
  assert.ok(noFee > quoteExactInput({ sqrtPriceX96: P, liquidity: L, amountIn: 1_000_000n, zeroForOne: true, feePips: 3000n }));
  assert.equal(quoteExactInput({ sqrtPriceX96: P, liquidity: 0n, amountIn: 1n, zeroForOne: true, feePips: 0n }), 0n);
});

test("jobPoolPriceFeed reads StateView, and returns null for a missing or empty pool", async () => {
  const client = (slot0: readonly [bigint, number, number, number], liquidity: bigint) =>
    ({ readContract: async ({ functionName }: { functionName: string }) => (functionName === "getSlot0" ? slot0 : liquidity) }) as unknown as PublicClient;
  const feed = jobPoolPriceFeed();
  const terms = { tokenIn: USDC, tokenOut: WETH, amountIn: 5_000_000n, minAmountOut: 1n, deadline: 0n } as const;
  assert.equal(await feed(terms, client([P, 0, 0, 3000], L)), 3730103390324923n);
  assert.equal(await feed(terms, client([0n, 0, 0, 0], 0n)), null);
  assert.equal(await feed(terms, client([P, 0, 0, 3000], 0n)), null);
});

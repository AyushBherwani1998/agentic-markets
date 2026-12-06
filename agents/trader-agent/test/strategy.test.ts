import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type Market, type Order, type PoolKey, type SwapRoute } from "@jobhook/seller-sdk/agent";
import { decodeFunctionData, parseAbi, zeroAddress } from "viem";
import { patientLimit } from "../src/strategy.ts";

const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const ADAPTER = "0x00000000000000000000000000000000000000ad";
const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: "0x00000000000000000000000000000000000000b1",
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.trader-agent.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: { outcome: 0, tokenIn: USDC, tokenOut: zeroAddress, amountIn: 5_000_000n, minAmountOut: 10_000n, deadline: 10_000n },
} as const satisfies Order;

const pool = (fee: number, tickSpacing: number): PoolKey => ({ currency0: zeroAddress, currency1: USDC, fee, tickSpacing, hooks: zeroAddress });
const venue = pool(1500, 30);
const old = pool(3000, 60);

/** The best venue quotes `best`; the old 0.3% pool a lot less. */
const routeOf = (best: bigint | null) => async (): Promise<SwapRoute | null> =>
  best === null
    ? null
    : {
        poolKey: venue,
        zeroForOne: false,
        amountOut: best,
        gasEstimate: 0n,
        quotes: [
          { poolKey: venue, zeroForOne: false, amountOut: best, gasEstimate: 0n },
          { poolKey: old, zeroForOne: false, amountOut: best / 30n, gasEstimate: 0n },
        ],
        skipped: [],
      };

const at = (secondsLeft: bigint): Market =>
  ({ now: 10_000n - secondsLeft, secondsLeft, publicClient: {}, contracts: { jobSwapAdapter: ADAPTER }, quote: async () => null }) as unknown as Market;

const decide = async (best: bigint | null, secondsLeft: bigint) =>
  normalizeDecision(await patientLimit({ improveBps: 30n, finalSeconds: 600n, findRoute: routeOf(best) }).decide(order, at(secondsLeft)));

test("patient limit: holds at the limit early, fills on a 0.3% improvement", async () => {
  assert.equal((await decide(9_999n, 5_000n)).fill, false);
  assert.equal((await decide(10_000n, 5_000n)).fill, false);
  assert.equal((await decide(10_029n, 5_000n)).fill, false);
  assert.equal((await decide(10_030n, 5_000n)).fill, true);
});

test("patient limit: fills at the limit near the deadline, never below it or without a venue", async () => {
  assert.equal((await decide(10_000n, 600n)).fill, true);
  assert.equal((await decide(9_999n, 60n)).fill, false);
  assert.equal((await decide(null, 60n)).fill, false);
});

test("best execution: swaps on the best venue through the adapter, with the buyer's limit as minOut", async () => {
  const d = await decide(10_030n, 5_000n);
  assert.ok(d.fill);
  assert.equal(d.calls.length, 2);
  assert.equal(d.calls[1].target, ADAPTER);
  const abi = parseAbi(["function swapExactIn((address,address,uint24,int24,address) key, bool zeroForOne, uint128 amountIn, uint128 minAmountOut, bytes hookData)"]);
  const { args } = decodeFunctionData({ abi, data: d.calls[1].callData });
  assert.deepEqual(args[0], [venue.currency0, venue.currency1, venue.fee, venue.tickSpacing, venue.hooks]);
  assert.equal(args[1], false);
  assert.equal(args[2], 5_000_000n);
  assert.equal(args[3], 10_000n);
  assert.match(d.note ?? "", /0\.15% pool .* next best 0\.3% pool/);
});

test("patient limit: waiting notes are a few stable states, not live numbers", async () => {
  const notes = new Set([(await decide(10_001n, 5_000n)).note, (await decide(10_002n, 5_000n)).note]);
  assert.equal(notes.size, 1);
});

test("patient limit: swaps only, and refuses orders that are about to expire", () => {
  const s = patientLimit();
  assert.deepEqual(s.outcomes, [0]);
  assert.deepEqual(s.services, ["swap"]);
  const refuse = (secondsLeft: bigint) =>
    s.accept!({ buyer: order.buyer, terms: { ...order.terms, deadline: 1_000n + secondsLeft } }, { now: 1_000n, publicClient: {} as Market["publicClient"], sellerName: "trader-agent.eth", contracts: {} as Market["contracts"] });
  assert.match(String(refuse(60n)), /120s/);
  assert.equal(refuse(3_600n), undefined);
});

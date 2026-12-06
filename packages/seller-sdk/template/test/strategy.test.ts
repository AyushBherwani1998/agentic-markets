import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type Market, type Order } from "@jobhook/seller-sdk/agent";
import { zeroAddress } from "viem";
import { strategy } from "../src/strategy.ts";

const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const ADAPTER = "0x00000000000000000000000000000000000000ad";
const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: "0x00000000000000000000000000000000000000b1",
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.__NAME__.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: { outcome: 0, tokenIn: USDC, tokenOut: zeroAddress, amountIn: 5_000_000n, minAmountOut: 1_000n, deadline: 2_000n },
} as const satisfies Order;

/** A chain whose V4Quoter answers `out` for every pool (null: every quote reverts). */
const market = (out: bigint | null): Market =>
  ({
    now: 1_000n,
    secondsLeft: 1_000n,
    contracts: { jobSwapAdapter: ADAPTER },
    publicClient: {
      simulateContract: async () => {
        if (out === null) throw new Error("revert");
        return { result: [out, 0n] };
      },
    },
    quote: async () => out,
  }) as unknown as Market;

test("swaps on the best pool once it meets the limit", async () => {
  assert.equal(normalizeDecision(await strategy.decide(order, market(999n))).fill, false);
  assert.equal(normalizeDecision(await strategy.decide(order, market(null))).fill, false);
  const d = normalizeDecision(await strategy.decide(order, market(1_000n)));
  assert.equal(d.fill, true);
  if (d.fill) assert.equal(d.calls.length, 2, "approve the adapter, then swapExactIn");
});

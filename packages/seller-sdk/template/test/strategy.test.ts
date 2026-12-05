import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type Market, type Order } from "@jobhook/seller-sdk/agent";
import { strategy } from "../src/strategy.ts";

const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: "0x00000000000000000000000000000000000000b1",
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.__NAME__.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: {
    tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
    amountIn: 5_000_000n,
    minAmountOut: 1_000n,
    deadline: 2_000n,
  },
} as const satisfies Order;

const market = (quote: bigint | null): Market =>
  ({ now: 1_000n, secondsLeft: 1_000n, publicClient: {} as Market["publicClient"], quote: async () => quote }) as Market;

test("fills once the price meets the limit", async () => {
  assert.equal(normalizeDecision(await strategy.shouldFill(order, market(999n))).fill, false);
  assert.equal(normalizeDecision(await strategy.shouldFill(order, market(1_000n))).fill, true);
  assert.equal(normalizeDecision(await strategy.shouldFill(order, market(null))).fill, false);
});

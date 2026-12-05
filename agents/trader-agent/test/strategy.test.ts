import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type Market, type Order } from "@jobhook/seller-sdk/agent";
import { patientLimit } from "../src/strategy.ts";

const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: "0x00000000000000000000000000000000000000b1",
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.trader-agent.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: {
    tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
    amountIn: 5_000_000n,
    minAmountOut: 10_000n,
    deadline: 10_000n,
  },
} as const satisfies Order;

const at = (quote: bigint | null, secondsLeft: bigint): Market =>
  ({ now: 10_000n - secondsLeft, secondsLeft, publicClient: {} as Market["publicClient"], quote: async () => quote }) as Market;

const s = patientLimit({ improveBps: 30n, finalSeconds: 600n });
const decide = async (quote: bigint | null, secondsLeft: bigint) => normalizeDecision(await s.shouldFill(order, at(quote, secondsLeft)));

test("patient limit: holds at the limit early, fills on a 0.3% improvement", async () => {
  assert.equal((await decide(9_999n, 5_000n)).fill, false);
  assert.equal((await decide(10_000n, 5_000n)).fill, false);
  assert.equal((await decide(10_029n, 5_000n)).fill, false);
  assert.equal((await decide(10_030n, 5_000n)).fill, true);
});

test("patient limit: fills at the limit near the deadline, never below it", async () => {
  assert.equal((await decide(10_000n, 600n)).fill, true);
  assert.equal((await decide(9_999n, 60n)).fill, false);
  assert.equal((await decide(null, 60n)).fill, false);
});

test("patient limit: notes are a few stable states, not live numbers", async () => {
  const notes = new Set([(await decide(10_001n, 5_000n)).note, (await decide(10_002n, 5_000n)).note]);
  assert.equal(notes.size, 1);
});

test("patient limit: refuses orders that are about to expire", () => {
  const refuse = (secondsLeft: bigint) =>
    s.accept!({ buyer: order.buyer, terms: { ...order.terms, deadline: 1_000n + secondsLeft } }, { now: 1_000n, publicClient: {} as Market["publicClient"], sellerName: "trader-agent.eth" });
  assert.match(String(refuse(60n)), /120s/);
  assert.equal(refuse(3_600n), undefined);
});

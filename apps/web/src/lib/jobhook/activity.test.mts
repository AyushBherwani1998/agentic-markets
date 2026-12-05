// node --test src/lib/jobhook/activity.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOKENS } from "../bazaar.ts";
import { describeEvent, mergeTimeline, type ChainEvent } from "./activity.ts";

const tokens = { tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH };
const ev = (eventName: string, args: Record<string, unknown>) =>
  describeEvent({ eventName, args } as Parameters<typeof describeEvent>[0], tokens, "fairfill.eth");

describe("describeEvent", () => {
  it("says what happened, in the order's tokens", () => {
    assert.equal(ev("OrderCreated", { fee: 6000n })?.text, "You placed the order (fee 0.006 USDC).");
    assert.equal(ev("FeeDeposited", { fee: 6000n })?.kind, "fee");
    assert.match(ev("OrderFilled", { amountIn: 2_000_000n, amountOut: 1_530_000_000_000_000n, challengeEnds: 1_800_000_000n })!.text, /2 USDC in, 0.00153 WETH out to you/);
    assert.equal(ev("OrderSettled", { fee: 6000n })?.text, "Settled: the 0.006 USDC fee went to fairfill.eth.");
    assert.equal(ev("OrderCancelled", {})?.kind, "cancelled");
    assert.match(ev("OrderExpired", {})!.text, /no funds moved/);
  });

  it("explains dispute outcomes", () => {
    assert.match(ev("DisputeResolved", { buyerWins: true, slashed: 1n, byDefault: false })!.text, /refunded, plus compensation/);
    assert.match(ev("DisputeResolved", { buyerWins: true, slashed: 0n, byDefault: true })!.text, /no ruling in time/);
    assert.match(ev("DisputeResolved", { buyerWins: false, slashed: 0n, byDefault: false })!.text, /went to the seller/);
  });

  it("ignores events it doesn't know", () => {
    assert.equal(ev("Claimed", {}), null);
  });
});

describe("mergeTimeline", () => {
  const chain = (kind: ChainEvent["kind"], timestamp: number): ChainEvent => ({
    kind, text: kind, timestamp, txHash: "0x01", blockNumber: 1n, logIndex: 0,
  });
  const log = (seq: number, timestamp: number, message: string) => ({
    id: String(seq), seller: "fairfill.eth", signer: "0x00" as const, orderId: null, seq, timestamp,
    level: "info" as const, message, txHash: null, signature: "0x" as const, receivedAt: 0,
  });

  it("orders by time; on a tie the chain event comes first, then agent seq", () => {
    const items = mergeTimeline(
      [chain("created", 100), chain("filled", 300)],
      [log(8, 200, "no price yet"), log(7, 100, "watching the pool"), log(9, 300, "filled it")],
      "fairfill.eth",
    );
    assert.deepEqual(items.map((i) => i.text), ["created", "watching the pool", "no price yet", "filled", "filled it"]);
    assert.equal(items[1].source, "agent");
  });
});

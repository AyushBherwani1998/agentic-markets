// node --test src/lib/jobhook/activity.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOKENS } from "../bazaar.ts";
import { describeEvent, mergeTimeline, type ChainEvent, type EventContext } from "./activity.ts";

const ctx: EventContext = { tokenIn: TOKENS.USDC, tokenOut: TOKENS.ETH, outcome: 0, seller: "fairfill.eth", tokenSymbol: "FAIR" };
const ev = (eventName: string, args: Record<string, unknown>, over: Partial<EventContext> = {}) =>
  describeEvent({ eventName, args }, { ...ctx, ...over });
const E18 = 10n ** 18n;

describe("describeEvent", () => {
  it("says what happened, in the order's tokens; the fee is USDC", () => {
    assert.equal(ev("OrderCreated", { fee: 100_000n })?.text, "You placed the order; the 0.10 USDC fee is held by JobMarket.");
    assert.match(
      ev("OrderFilled", { amountIn: 2_000_000n, amountOut: 1_530_000_000_000_000n, challengeEnds: 1_800_000_000n })!.text,
      /checked by your delegation: 2 USDC in, 0.00153 ETH out to you/,
    );
    assert.equal(ev("OrderCancelled", {})?.kind, "cancelled");
    assert.match(ev("OrderCancelled", {})!.text, /fee was credited back/);
    assert.match(ev("OrderExpired", {})!.text, /Nothing left your account, and the fee was credited back/);
  });

  it("VaultValue fills report the vault value received", () => {
    const t = ev("OrderFilled", { amountIn: 100_000_000n, amountOut: 99_999_999n, challengeEnds: 1n }, { tokenOut: TOKENS.USDC, outcome: 1 })!.text;
    assert.match(t, /100 USDC in, vault shares worth 99.999999 USDC for you/);
  });

  it("settlement: the fee bought the agent token, with the burn from the same tx's RevenueSwap", () => {
    assert.equal(
      ev("OrderSettled", { fee: 100_000n, boughtBack: 100_000n }, { revenueSwap: { tokensOut: 9_000n * E18, burned: 2_700n * E18 } })?.text,
      "Settled: the 0.10 USDC fee bought 9.0k FAIR for fairfill.eth; 30% burned.",
    );
    assert.equal(
      ev("OrderSettled", { fee: 100_000n, boughtBack: 60_000n })?.text,
      "Settled: the 0.06 USDC fee bought FAIR for fairfill.eth; 30% burned. 0.04 USDC went to fairfill.eth in USDC.",
    );
    assert.equal(ev("OrderSettled", { fee: 100_000n, boughtBack: 0n })?.text, "Settled: the 0.10 USDC fee was paid to fairfill.eth in USDC.");
  });

  it("a lost dispute slashes the stake", () => {
    const t = ev("StakeSlashed", { amount: 5_000_000n * E18, usdcToBuyer: 1_250_000n }, { penaltySwap: { tokensIn: 5_000_000n * E18, usdcOut: 1_250_000n } })!;
    assert.equal(t.kind, "slashed");
    assert.equal(t.text, "fairfill.eth lost the dispute: 5.0M FAIR of its stake was slashed. 5.0M were sold into the pool. 1.25 USDC went to you.");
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

describe("executor records", () => {
  const ID = "0x237ad497897bcd259c147fae6fe48151025e007a6389e457b821784d6ce5ca04";

  it("recordKeys: the order's or mandate's status, permission and logHash keys, lowercased", async () => {
    const { recordKeys } = await import("./activity.ts");
    assert.deepEqual(recordKeys("order", ID.toUpperCase().replace("0X", "0x") as `0x${string}`), [
      `jobhook.order.${ID}.status`,
      `jobhook.order.${ID}.permission`,
      `jobhook.order.${ID}.logHash`,
    ]);
    assert.equal(recordKeys("mandate", ID)[0], `jobhook.mandate.${ID}.status`);
  });

  it("describeRecord: plain words for status, permission and the log anchor", async () => {
    const { describeRecord } = await import("./activity.ts");
    assert.equal(describeRecord(`jobhook.order.${ID}.status`, "waiting"), "Status: waiting for the right moment");
    assert.equal(describeRecord(`jobhook.order.${ID}.status`, "filled 0.031 WETH at 3,220"), "Status: filled · 0.031 WETH at 3,220");
    assert.equal(describeRecord(`jobhook.order.${ID}.permission`, "0xf3a0"), "Published the permission you signed");
    assert.match(describeRecord(`jobhook.order.${ID}.logHash`, "0x1234567890abcdef")!, /Anchored the agent's signed log .*0x12345678…/);
    assert.equal(describeRecord(`jobhook.order.${ID}.other`, "x"), null);
  });

  it("mergeTimeline: chain, then the agent's line, then the record it wrote, at the same second", async () => {
    const { mergeTimeline } = await import("./activity.ts");
    const items = mergeTimeline(
      [{ kind: "created", text: "placed", timestamp: 100, txHash: "0x01", blockNumber: 1n, logIndex: 0 }],
      [{ seller: "fairfill.eth", orderId: ID, seq: 1, timestamp: 100, level: "info", message: "attached", txHash: null, signature: "0x" } as never],
      "fairfill.eth",
      [{ name: "ayush.fairfill.eth", key: `jobhook.order.${ID}.status`, value: "waiting", text: "Status: waiting", timestamp: 100, txHash: "0x02", blockNumber: 1n, logIndex: 1 }],
    );
    assert.deepEqual(items.map((i) => i.source), ["chain", "agent", "record"]);
  });
});

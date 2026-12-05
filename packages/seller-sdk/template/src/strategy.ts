import type { Strategy } from "@jobhook/seller-sdk/agent";

/**
 * Your strategy. JobHook already enforces the buyer's terms on chain: the swap
 * must be exactly `amountIn`, return at least `minAmountOut`, and land before
 * `deadline`. So a strategy only decides which orders to take and when to fill.
 *
 * This one fills as soon as the price meets the limit, and holds while it
 * doesn't. Notes go to the signed activity log whenever they change, so keep
 * them to a few distinct states rather than live numbers.
 */
export const strategy: Strategy = {
  name: "__NAME__",

  // Optional: refuse an order before spending gas on the buyer's executor.
  accept({ terms }, { now }) {
    if (terms.deadline - now < 120n) return "the deadline is less than two minutes away";
  },

  async shouldFill(order, market) {
    const quote = await market.quote();
    if (quote === null) return { fill: false, note: "no price yet" };
    if (quote < order.terms.minAmountOut) return { fill: false, note: "price is below the limit" };
    return { fill: true, note: "price meets the limit" };
  },

  pollMs: 15_000,
};

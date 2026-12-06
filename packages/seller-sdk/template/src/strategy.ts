import { bestSwapRoute, describePool, swapCalls, type Strategy } from "@jobhook/seller-sdk/agent";

/**
 * Your strategy. The buyer's delegation already enforces their terms on chain: at most
 * `amountIn` of tokenIn leaves their account, at least `minAmountOut` of tokenOut arrives,
 * before `deadline`. Any venue is allowed: the result is what's checked. So a strategy decides
 * which orders to take, when to act, and which calls to run from the buyer's account.
 *
 * This one swaps as soon as the best pool (quoted across venues) meets the limit, and holds
 * while none does. Notes go to the signed activity log whenever they change, so keep them to
 * a few distinct states rather than live numbers.
 */
export const strategy: Strategy = {
  name: "__NAME__",
  // 0 = Balance (swaps). Add 1 for VaultValue (yield) orders.
  outcomes: [0],

  // Optional: refuse an order before spending gas on the buyer's executor.
  accept({ terms }, { now }) {
    if (terms.deadline - now < 120n) return "the deadline is less than two minutes away";
  },

  async decide(order, market) {
    const { tokenIn, tokenOut, amountIn, minAmountOut } = order.terms;
    const route = await bestSwapRoute(market.publicClient, { tokenIn, tokenOut, amountIn });
    if (!route) return { fill: false, note: "no pool quotes this pair" };
    if (route.amountOut < minAmountOut) return { fill: false, note: "the best price is below the limit" };
    return {
      fill: true,
      note: `best venue ${describePool(route.poolKey)} meets the limit`,
      calls: swapCalls({
        tokenIn,
        amountIn,
        poolKey: route.poolKey,
        zeroForOne: route.zeroForOne,
        minOut: minAmountOut,
        adapter: market.contracts.jobSwapAdapter,
      }),
    };
  },

  pollMs: 15_000,
};

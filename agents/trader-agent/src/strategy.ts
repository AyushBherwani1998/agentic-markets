import {
  bestSwapRoute,
  describePool,
  swapCalls,
  type BestSwapRouteOptions,
  type Strategy,
  type SwapRoute,
} from "@jobhook/seller-sdk/agent";
import type { Address, PublicClient } from "viem";

export type RouteFinder = (client: PublicClient, args: { tokenIn: Address; tokenOut: Address; amountIn: bigint }) => Promise<SwapRoute | null>;

export type PatientLimitOptions = {
  /** Fill early only when the best venue beats the buyer's limit by this much (basis points). */
  improveBps?: bigint;
  /** In the last `finalSeconds` before the deadline, fill at anything that meets the limit. */
  finalSeconds?: bigint;
  /** Refuse orders with less time than this left. */
  minSeconds?: bigint;
  /** Extra pools to quote, and other venue-finder options. */
  routes?: BestSwapRouteOptions;
  /** Override the venue finder (tests). Default: bestSwapRoute across the candidate pools. */
  findRoute?: RouteFinder;
};

const pct = (bps: bigint) => `${Number(bps) / 100}%`;

/**
 * FairFill: best-execution swaps with patient-limit timing. Every tick it quotes the order on
 * every candidate Uniswap v4 pool (bestSwapRoute) and, when it acts, swaps on the pool that pays
 * the most. It holds out for a price better than the buyer's limit, so the buyer gets more than
 * they asked for, and falls back to filling at the limit near the deadline instead of letting
 * the order expire. The buyer's caveats still enforce the limit on chain. Outcome 0 only
 * (tokenOut may be native ETH).
 */
export function patientLimit({
  improveBps = 30n,
  finalSeconds = 600n,
  minSeconds = 120n,
  routes,
  findRoute = (client, args) => bestSwapRoute(client, args, routes),
}: PatientLimitOptions = {}): Strategy {
  return {
    name: "patient-limit",
    outcomes: [0],
    services: ["swap"],
    accept({ terms }, { now }) {
      if (terms.deadline - now < minSeconds) return `the deadline is less than ${minSeconds}s away`;
    },
    async decide(order, market) {
      const { tokenIn, tokenOut, amountIn, minAmountOut: limit } = order.terms;
      const route = await findRoute(market.publicClient, { tokenIn, tokenOut, amountIn });
      if (!route) return { fill: false, note: "no venue quotes this pair yet" };
      const quote = route.amountOut;
      if (quote < limit) return { fill: false, note: "the best venue is below the limit" };
      const fill = (why: string) => {
        const next = route.quotes[1];
        const vs = next ? `, next best ${describePool(next.poolKey)} ${next.amountOut}` : "";
        return {
          fill: true as const,
          note: `${why}: swapping on ${describePool(route.poolKey)} for ${quote} (limit ${limit}${vs})`,
          calls: swapCalls({
            tokenIn,
            amountIn,
            poolKey: route.poolKey,
            zeroForOne: route.zeroForOne,
            minOut: limit,
            adapter: market.contracts.jobSwapAdapter,
          }),
        };
      };
      if (quote * 10_000n >= limit * (10_000n + improveBps)) return fill(`the best venue beats the limit by at least ${pct(improveBps)}`);
      if (market.secondsLeft <= finalSeconds) return fill("close to the deadline: filling at the limit");
      return { fill: false, note: `the best venue meets the limit; holding out for ${pct(improveBps)} better` };
    },
    pollMs: 15_000,
  };
}

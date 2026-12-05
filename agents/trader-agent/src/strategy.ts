import type { Strategy } from "@jobhook/seller-sdk/agent";

export type PatientLimitOptions = {
  /** Fill early only when the price beats the buyer's limit by this much (basis points). */
  improveBps?: bigint;
  /** In the last `finalSeconds` before the deadline, fill at anything that meets the limit. */
  finalSeconds?: bigint;
  /** Refuse orders with less time than this left. */
  minSeconds?: bigint;
};

/**
 * The trader agent's strategy: a patient limit order. It holds out for a price
 * better than the buyer's limit, so the buyer gets more than they asked for,
 * and falls back to filling at the limit near the deadline instead of letting
 * the order expire. JobHook still enforces the limit itself on chain.
 */
export function patientLimit({ improveBps = 30n, finalSeconds = 600n, minSeconds = 120n }: PatientLimitOptions = {}): Strategy {
  const pct = `${Number(improveBps) / 100}%`;
  return {
    name: "patient-limit",
    accept({ terms }, { now }) {
      if (terms.deadline - now < minSeconds) return `the deadline is less than ${minSeconds}s away`;
    },
    async shouldFill(order, market) {
      const quote = await market.quote();
      if (quote === null) return { fill: false, note: "no price yet" };
      const limit = order.terms.minAmountOut;
      if (quote < limit) return { fill: false, note: "price is below the limit" };
      if (quote * 10_000n >= limit * (10_000n + improveBps)) return { fill: true, note: `price beats the limit by at least ${pct}` };
      if (market.secondsLeft <= finalSeconds) return { fill: true, note: "close to the deadline: filling at the limit" };
      return { fill: false, note: `price meets the limit; holding out for ${pct} better` };
    },
    pollMs: 15_000,
  };
}

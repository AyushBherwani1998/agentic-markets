import type { Address, Hex, PublicClient } from "viem";
import type { OrderTerms } from "./terms.ts";

/**
 * The only part of a JobHook seller that is the seller's own. Everything else
 * (executors, ENS records, the kill switch, signed logs, the HTTP API, and
 * the fill through JobRouter) is protocol and comes from createSellerAgent.
 *
 * JobHook fixes what a fill is: one exact-input swap of `amountIn` returning at
 * least `minAmountOut`, before `deadline`. A strategy decides which orders to
 * take and when to fill them. It cannot fill outside the terms: the hook
 * reverts any swap that breaks them.
 */
export interface Strategy {
  /** Short name, shown in /health and the agent's logs, e.g. "patient-limit". */
  name: string;
  /**
   * Optional: called on POST /spawn before the seller spends gas on an
   * executor. Return a reason (string) to refuse the order, or nothing to take it.
   */
  accept?(request: SpawnRequest, ctx: AcceptContext): AcceptResult | Promise<AcceptResult>;
  /**
   * Called for every open order on each tick until it fills or its deadline
   * passes. Return true to fill now. A `note` is written to the signed
   * activity log whenever it changes, so the buyer (and a dispute) can see why.
   */
  shouldFill(order: Order, market: Market): Decision | Promise<Decision>;
  /** Tick interval in ms (default 15 000). */
  pollMs?: number;
}

export type AcceptResult = string | undefined | void;
export type Decision = boolean | { fill: boolean; note?: string };

export type SpawnRequest = { buyer: Address; terms: OrderTerms };
export type AcceptContext = { now: bigint; publicClient: PublicClient; sellerName: string };

/** An order attached to one of this seller's executors, still open. */
export type Order = {
  orderId: Hex;
  buyer: Address;
  /** The buyer's executor smart account, the only account allowed to fill. */
  executor: Address;
  /** Its ENS name, e.g. "ayush.trader-agent.eth". */
  executorName: string;
  terms: OrderTerms;
  termsHash: Hex;
  delegationHash?: Hex;
  /** Unix ms when the order was attached. */
  attachedAt: number;
};

export type Market = {
  /** Latest block timestamp (Unix seconds). */
  now: bigint;
  /** Seconds until the order's deadline. */
  secondsLeft: bigint;
  publicClient: PublicClient;
  /**
   * tokenOut the order's amountIn would get right now, from the agent's price
   * feed (createSellerAgent's `priceFeed`). Null when there is no feed or no price.
   */
  quote(): Promise<bigint | null>;
};

/** Expected tokenOut for `terms.amountIn` of `terms.tokenIn`, or null if unknown. */
export type PriceFeed = (terms: OrderTerms, publicClient: PublicClient) => Promise<bigint | null>;

/**
 * Sends the fill. The runtime will ship the JobRouter filler (a user operation
 * from the executor smart account, redeeming the buyer's delegation) once
 * JobRouter is deployed. Until then a seller can plug one in for testing.
 */
export interface Filler {
  fill(order: Order): Promise<{ txHash: Hex; amountOut?: bigint }>;
}

export const normalizeDecision = (d: Decision): { fill: boolean; note?: string } =>
  typeof d === "boolean" ? { fill: d } : { fill: d.fill, note: d.note?.trim() || undefined };
